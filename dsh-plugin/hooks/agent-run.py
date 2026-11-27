#!/usr/bin/env python3
"""Report local agent lifecycle hooks to AI 清单 through the todo CLI."""

import errno
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path, PureWindowsPath
import re
import subprocess
import sys
import time
from uuid import NAMESPACE_URL, uuid5

START_EVENTS = {"SessionStart", "UserPromptSubmit"}
PAUSE_EVENTS = {"Stop", "Interrupt"}
TERMINAL = {"succeeded", "failed", "cancelled", "dismissed"}
EVENTS = START_EVENTS | PAUSE_EVENTS | {"SessionEnd"}
SOURCE = sys.argv[1] if len(sys.argv) > 1 else "codex"
LABEL, HOME_VAR = {
    "codex": ("Codex", "CODEX_HOME"),
    "dsh": ("DSH", "DSH_HOME"),
    "opencode": ("OpenCode", "OPENCODE_CONFIG_DIR"),
    "qoder": ("Qoder", "QODER_HOME"),
}[SOURCE]


class ReportError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def stable_id(value):
    return str(uuid5(NAMESPACE_URL, f"dsh-task-board:{SOURCE}:" + value))


def todo(deadline, command, *args, request_id=None):
    argv = ["todo", "--output", "json", "--timeout", "1", "agent", command, *args]
    if request_id is not None:
        argv.extend(("--request-id", request_id))
    env = os.environ.copy()
    env.pop("TODOLIST_TOKEN", None)
    for attempt in range(2):
        remaining = deadline - time.monotonic()
        if remaining <= 0.05:
            raise ReportError("deadline exceeded")
        try:
            result = subprocess.run(argv, capture_output=True, text=True, timeout=remaining, env=env)
        except subprocess.TimeoutExpired as error:
            raise ReportError("deadline exceeded") from error
        if result.returncode == 0:
            return json.loads(result.stdout)["data"]
        try:
            code = json.loads(result.stderr)["error"]["code"]
        except (ValueError, KeyError, TypeError):
            code = f"todo exited with status {result.returncode}"
        if attempt == 0 and (result.returncode == 7 or code in {"NETWORK_ERROR", "REQUEST_TIMEOUT"}):
            continue
        raise ReportError(code)


def read_run(deadline, run_id):
    try:
        return todo(deadline, "get", run_id)
    except ReportError as error:
        if error.code == "AGENT_RUN_NOT_FOUND":
            return None
        raise


def read_title(index_path, session):
    title = None
    try:
        with index_path.open(encoding="utf-8") as index:
            for line in index:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(entry, dict) or entry.get("id") != session:
                    continue
                name = entry.get("thread_name")
                if isinstance(name, str) and name.strip():
                    title = name.strip()[:160]
    except (OSError, UnicodeError):
        pass
    return title


def create_run(deadline, run_id, session, cwd, title):
    path = PureWindowsPath(cwd) if PureWindowsPath(cwd).drive else Path(cwd)
    workspace = path.name.strip()[:120] or "workspace"
    title = title or f"{workspace} · {session[:12]}"
    try:
        todo(
            deadline,
            "start",
            "--id", run_id,
            f"--title={title}",
            f"--source={SOURCE}",
            f"--summary={LABEL} 会话开始",
            f"--session-ref={session}",
            f"--workspace={workspace}",
            request_id=stable_id(f"{run_id}:create"),
        )
    except ReportError as error:
        if error.code not in {"AGENT_RUN_ID_CONFLICT", "IDEMPOTENCY_CONFLICT"}:
            raise
        run = read_run(deadline, run_id)
        if run is None or run.get("session_ref") != session:
            raise


def transition(deadline, run_id, event, run):
    status = run["status"]
    if status in TERMINAL:
        return
    if event in START_EVENTS and status == "waiting_user":
        command, args = "resume", (f"--summary={LABEL} 继续执行",)
    elif status == "running" and event in PAUSE_EVENTS:
        reason = {
            "Interrupt": f"{LABEL} 执行被中断",
            "Stop": f"{LABEL} 等待下一条消息",
        }[event]
        command, args = "wait", (f"--reason={reason}",)
    elif event == "SessionEnd":
        command, args = "finish", ("--outcome=succeeded", f"--summary={LABEL} 会话已结束")
    else:
        return

    version = str(run["version"])
    return todo(
        deadline, command, run_id, "--expected-version", version, *args,
        request_id=stable_id(f"{run_id}:{version}:{event}"),
    )


def ended_on_board(run_id):
    if os.name == "nt":
        config = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    else:
        config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    api_url = os.environ["TODOLIST_API_URL"].strip().rstrip("/")
    key = json.dumps([api_url, run_id], ensure_ascii=False, separators=(",", ":"))
    name = sha256(key.encode()).hexdigest()
    return any(
        (config / "todolist" / f"task-board-{state}-runs" / name).is_file()
        for state in ("ended", "completed")
    )


def sync_title(deadline, run_id, run, version, title):
    if title is None or title == run.get("title") or run["status"] in TERMINAL:
        return
    try:
        todo(
            deadline, "rename", run_id, "--expected-version", str(version),
            f"--title={title}",
            request_id=stable_id(f"{run_id}:{version}:rename:{title}"),
        )
    except ReportError as error:
        # An older server rejects the event. Lifecycle reporting still works.
        if error.code not in {"VALIDATION_ERROR", "AGENT_VERSION_CONFLICT", "AGENT_INVALID_TRANSITION"}:
            raise


def report(payload, event, deadline, state_path):
    session = payload["session_id"]
    turn = payload.get("turn_id")
    if SOURCE == "codex":
        title = read_title(state_path.parent.parent / "session_index.jsonl", session)
    else:
        title = (payload.get("title") or "").strip()[:160] or None
    try:
        state = json.loads(state_path.read_text())
    except FileNotFoundError:
        state = {}

    # A repeated prompt for a finished turn or a delayed pause from an older
    # turn must not overwrite the state of the current turn.
    prior_turn = state.get("turn")
    if isinstance(turn, str) and prior_turn is not None:
        if event in PAUSE_EVENTS and turn != prior_turn:
            return
        if event == "UserPromptSubmit" and turn == prior_turn and state.get("paused"):
            return

    if event == "TitleChanged":
        if not state:
            return
        run_id = stable_id(f"{session}:{state.get('generation', 0)}")
        run = read_run(deadline, run_id)
        if run is not None:
            sync_title(deadline, run_id, run, run["version"], title)
        return

    generation = state.get("generation", 0)
    version = None
    while True:
        run_id = stable_id(f"{session}:{generation}")
        ended = ended_on_board(run_id)
        if ended and event in START_EVENTS:
            if event == "UserPromptSubmit" and isinstance(turn, str) and turn == prior_turn:
                return
            generation += 1
            continue
        run = read_run(deadline, run_id)
        if run is None:
            if event not in START_EVENTS:
                return
            create_run(deadline, run_id, session, payload.get("cwd") or "", title)
            break
        new_prompt = event == "UserPromptSubmit" and (not isinstance(turn, str) or turn != prior_turn)
        if run["status"] in TERMINAL and (
            event == "SessionStart" or new_prompt and (SOURCE != "codex" or run["status"] == "dismissed")
        ):
            generation += 1
            continue
        if run["status"] in TERMINAL:
            return
        try:
            result = transition(deadline, run_id, event, run)
        except ReportError as error:
            if error.code not in {"AGENT_VERSION_CONFLICT", "AGENT_INVALID_TRANSITION"}:
                raise
            run = read_run(deadline, run_id)
            if run is None:
                return
            result = transition(deadline, run_id, event, run)
        version = run["version"] if result is None else result["version"]
        break

    state["generation"] = generation
    if event == "SessionStart":
        state.pop("turn", None)
        state.pop("paused", None)
    elif isinstance(turn, str):
        state["turn"] = turn
        state["paused"] = event in PAUSE_EVENTS
    temporary = state_path.with_suffix(".tmp")
    temporary.write_text(json.dumps(state))
    temporary.replace(state_path)
    if version is not None and event != "SessionEnd":
        sync_title(deadline, run_id, run, version, title)


def handle(payload):
    event = payload.get("hook_event_name")
    session = payload.get("session_id")
    if event not in EVENTS and (SOURCE not in {"dsh", "opencode"} or event != "TitleChanged"):
        return
    if not isinstance(session, str) or not 0 < len(session) <= 300:
        return
    if event == "SessionStart" and payload.get("source") == "compact":
        return

    deadline = time.monotonic() + (2.7 if event in {"SessionEnd", "Interrupt"} else 4.7)
    if not os.environ.get("TODOLIST_API_URL"):
        raise ReportError(f"configure TODOLIST_API_URL for {LABEL}")

    default_home = Path.home() / f".{SOURCE}"
    if SOURCE == "opencode":
        default_home = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / SOURCE
    agent_home = Path(os.environ.get(HOME_VAR) or default_home)
    directory = agent_home / "task-board-agent-runs"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = stable_id(os.environ["TODOLIST_API_URL"].rstrip("/") + ":" + session)
    with (directory / f"{key}.lock").open("a") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as error:
                if error.errno not in {errno.EACCES, errno.EAGAIN}:
                    raise
                if time.monotonic() >= deadline:
                    raise ReportError("session is busy") from error
                time.sleep(0.025)
        report(payload, event, deadline, directory / f"{key}.json")


def main():
    event = None
    try:
        payload = json.load(sys.stdin)
        event = payload.get("hook_event_name")
        if SOURCE == "qoder" and event == "StopFailure":
            payload["hook_event_name"] = "Interrupt"
        handle(payload)
    except ReportError as error:
        # Avoid echoing subprocess output, HTTP messages, or hook payloads.
        print(f"task-board: {re.sub(r'[^a-zA-Z0-9_ .-]', '', error.code)[:160]}", file=sys.stderr)
    except (OSError, KeyError, ValueError, TypeError, AttributeError) as error:
        print(f"task-board: {type(error).__name__}", file=sys.stderr)
    if SOURCE == "codex" and event == "Stop":
        print("{}")


if __name__ == "__main__":
    main()

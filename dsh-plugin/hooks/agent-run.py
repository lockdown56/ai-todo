#!/usr/bin/env python3
"""Report local agent lifecycle hooks to AI 清单 through the todo CLI."""

import errno
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path, PureWindowsPath
import re
import sqlite3
import subprocess
import sys
import time
from uuid import NAMESPACE_URL, uuid5

START_EVENTS = {"SessionStart", "UserPromptSubmit"}
PAUSE_EVENTS = {"Stop", "Interrupt"}
# A user question or approval keeps the turn open. These events report that
# wait and its settlement without pretending the turn ended.
MID_TURN_EVENTS = {"WaitUser", "ResumeUser"}
TERMINAL = {"succeeded", "failed", "cancelled", "dismissed"}
EVENTS = START_EVENTS | PAUSE_EVENTS | MID_TURN_EVENTS | {"SessionEnd"}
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
    if title:
        return title
    for database in (index_path.parent / "state_5.sqlite", index_path.parent / "sqlite" / "state_5.sqlite"):
        if not database.is_file():
            continue
        try:
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=0.1) as connection:
                row = connection.execute("SELECT title FROM threads WHERE id = ?", (session,)).fetchone()
                if row and isinstance(row[0], str) and row[0].strip():
                    return row[0].strip()[:160]
        except sqlite3.Error:
            continue
    return None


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


def transition(deadline, run_id, event, run, detail=None):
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
    elif event == "WaitUser" and status == "running":
        reason = detail.strip()[:2000] if isinstance(detail, str) and detail.strip() else f"{LABEL} 等待用户处理"
        command, args = "wait", (f"--reason={reason}",)
    elif event == "ResumeUser" and status == "waiting_user":
        command, args = "resume", (f"--summary={LABEL} 继续执行",)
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

    # Opening/resuming the app is not evidence that a turn is running.
    if SOURCE == "codex" and event == "SessionStart":
        if state:
            run_id = stable_id(f"{session}:{state.get('generation', 0)}")
            run = read_run(deadline, run_id)
            if run is not None:
                sync_title(deadline, run_id, run, run["version"], title)
        return

    # A repeated prompt for a finished turn or a delayed pause from an older
    # turn must not overwrite the state of the current turn. A wait inside the
    # turn only applies while that same turn is open and not already paused.
    prior_turn = state.get("turn")
    if event in MID_TURN_EVENTS:
        if not isinstance(turn, str) or prior_turn is None or turn != prior_turn or state.get("paused"):
            return
    elif isinstance(turn, str) and prior_turn is not None:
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
            event == "SessionStart" or new_prompt
        ):
            generation += 1
            continue
        if run["status"] in TERMINAL:
            return
        try:
            result = transition(deadline, run_id, event, run, payload.get("reason"))
        except ReportError as error:
            if error.code not in {"AGENT_VERSION_CONFLICT", "AGENT_INVALID_TRANSITION"}:
                raise
            run = read_run(deadline, run_id)
            if run is None:
                return
            result = transition(deadline, run_id, event, run, payload.get("reason"))
        version = run["version"] if result is None else result["version"]
        break

    state["generation"] = generation
    if event == "SessionStart":
        state.pop("turn", None)
        state.pop("paused", None)
    elif event in MID_TURN_EVENTS:
        # A wait inside the turn leaves the turn boundary state alone.
        pass
    elif isinstance(turn, str):
        state["turn"] = turn
        state["paused"] = event in PAUSE_EVENTS
    temporary = state_path.with_suffix(".tmp")
    temporary.write_text(json.dumps(state))
    temporary.replace(state_path)
    if version is not None and event != "SessionEnd" and event not in MID_TURN_EVENTS:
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


def codex_process():
    """Capture the owning Linux Codex process, including its start time."""
    pid = os.getppid()
    while pid > 1:
        try:
            directory = Path(f"/proc/{pid}")
            fields = (directory / "stat").read_text().rsplit(")", 1)[1].split()
            executable = (directory / "exe").resolve().name
            if executable in {"codex", "codex.exe"}:
                return [pid, fields[19]]
            pid = int(fields[1])
        except (OSError, ValueError, IndexError):
            break
    return None


def start_watcher(payload):
    # Older clients may omit transcript_path or turn_id; their lifecycle hooks
    # continue to work without a background observer.
    if not isinstance(payload.get("turn_id"), str) or not isinstance(payload.get("transcript_path"), str):
        return
    if not Path(payload["transcript_path"]).is_file():
        return
    watched = {key: payload[key] for key in ("session_id", "turn_id", "transcript_path")}
    watched["owner"] = codex_process()
    process = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "codex", "--watch"],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    process.stdin.write(json.dumps(watched).encode())
    process.stdin.close()


def watch_turn(payload):
    """Reconcile a missed Stop from transcript evidence, never from elapsed time."""
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    key = stable_id(os.environ["TODOLIST_API_URL"].rstrip("/") + ":" + payload["session_id"])
    directory = home / "task-board-agent-runs"
    watch_key = stable_id(payload["session_id"] + ":" + payload["turn_id"])
    with (directory / f"{watch_key}.watch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        offset = 0
        stopped = None
        while True:
            state = json.loads((directory / f"{key}.json").read_text())
            if state.get("turn") != payload["turn_id"] or state.get("paused"):
                return
            if stopped is None:
                with Path(payload["transcript_path"]).open(encoding="utf-8") as transcript:
                    transcript.seek(offset)
                    while True:
                        position = transcript.tell()
                        line = transcript.readline()
                        if not line.endswith("\n"):
                            offset = position
                            break
                        offset = transcript.tell()
                        try:
                            entry = json.loads(line)
                        except ValueError:
                            continue
                        message = entry.get("payload", {})
                        if entry.get("type") == "event_msg" and message.get("turn_id") == payload["turn_id"]:
                            if message.get("type") in {"task_complete", "turn_aborted"}:
                                stopped = "Stop" if message["type"] == "task_complete" else "Interrupt"
                owner = payload.get("owner")
                if owner:
                    try:
                        fields = Path(f"/proc/{owner[0]}/stat").read_text().rsplit(")", 1)[1].split()
                        alive = fields[19] == owner[1] and fields[0] != "Z"
                    except (OSError, IndexError):
                        alive = False
                    if not alive:
                        stopped = stopped or "Interrupt"
            if stopped:
                try:
                    handle({**payload, "hook_event_name": stopped})
                except ReportError:
                    # Keep the completion evidence and retry after an API outage.
                    pass
            time.sleep(2)


def main():
    event = None
    try:
        payload = json.load(sys.stdin)
        if SOURCE == "codex" and "--watch" in sys.argv:
            watch_turn(payload)
            return
        event = payload.get("hook_event_name")
        if SOURCE == "qoder" and event == "StopFailure":
            payload["hook_event_name"] = "Interrupt"
        handle(payload)
        if SOURCE == "codex" and event == "UserPromptSubmit":
            start_watcher(payload)
    except ReportError as error:
        # Avoid echoing subprocess output, HTTP messages, or hook payloads.
        print(f"task-board: {re.sub(r'[^a-zA-Z0-9_ .-]', '', error.code)[:160]}", file=sys.stderr)
    except (OSError, KeyError, ValueError, TypeError, AttributeError) as error:
        print(f"task-board: {type(error).__name__}", file=sys.stderr)
    if SOURCE == "codex" and event == "Stop":
        print("{}")


if __name__ == "__main__":
    main()

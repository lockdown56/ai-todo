"""Exercise the hook via the real todo CLI and an isolated fixture API."""

from collections import defaultdict
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sqlite3
import time
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from uuid import UUID

HOOK = Path(__file__).resolve().parents[1] / "hooks" / "codex" / "task-board-agent-run.sh"
ROUTE = "/api/v1/agent-runs"
KEY = "tdl_hook_fixture"


class AgentAPI(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def reject(self, status, code):
        self.respond(status, {"error": {"code": code, "message": code}})

    def do_GET(self):
        if self.headers.get("Authorization") != f"Bearer {KEY}":
            return self.reject(403, "WRONG_KEY")
        run = self.server.runs.get(self.path.removeprefix(f"{ROUTE}/"))
        if run is None:
            return self.reject(404, "AGENT_RUN_NOT_FOUND")
        self.respond(200, run)

    def do_POST(self):
        if self.headers.get("Authorization") != f"Bearer {KEY}":
            return self.reject(403, "WRONG_KEY")
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        request = str(UUID(self.headers["Idempotency-Key"]))
        self.server.attempts[request].append((self.path, body))
        if request in self.server.receipts:
            return self.respond(200, self.server.receipts[request])
        if self.path.endswith("/events") and self.server.fail_events:
            self.server.fail_events -= 1
            return self.reject(503, "SERVICE_UNAVAILABLE")

        if self.path == ROUTE:
            run = {**body, "status": "running", "version": 1}
            if run["id"] in self.server.runs:
                return self.reject(409, "AGENT_RUN_ID_CONFLICT")
            self.server.runs[run["id"]] = run
        else:
            run = self.server.runs[self.path.split("/")[-2]]
            if self.server.conflict:
                self.server.conflict = False
                run["version"] += 1
            if body["expected_version"] != run["version"]:
                return self.reject(409, "AGENT_VERSION_CONFLICT")
            if body["type"] == "rename":
                run["title"] = body["title"]
            else:
                run["status"] = {
                    "wait": "waiting_user", "resume": "running", "finish": "succeeded",
                }[body["type"]]
            run["version"] += 1

        response = {"run_id": run["id"], "version": run["version"]}
        self.server.receipts[request] = response
        if self.server.disconnect:
            self.server.disconnect = False
            self.close_connection = True
            return
        self.respond(201 if self.path == ROUTE else 200, response)


class CodexHookTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), AgentAPI)
        self.server.runs = {}
        self.server.receipts = {}
        self.server.attempts = defaultdict(list)
        self.server.conflict = False
        self.server.disconnect = False
        self.server.fail_events = 0
        self.api_url = f"http://127.0.0.1:{self.server.server_port}"
        auth_store = Path(self.temp.name) / "todolist" / "auth.json"
        auth_store.parent.mkdir()
        auth_store.write_text(json.dumps({
            self.api_url: {"credential_type": "api_key", "api_key": KEY},
        }))
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        Thread(target=self.server.serve_forever, daemon=True).start()

    def event(self, event, **payload):
        result = subprocess.run(
            ["/bin/sh", str(HOOK), self.api_url],
            input=json.dumps({
                "hook_event_name": event,
                "session_id": "thread-fixture-123",
                "cwd": "/private/path/example-project",
                **payload,
            }),
            env={
                **os.environ,
                "CODEX_HOME": self.temp.name,
                "XDG_CONFIG_HOME": self.temp.name,
                "TODOLIST_API_URL": self.api_url,
                "TODOLIST_API_KEY": "",
                "TODOLIST_TOKEN": "ignored-by-the-hook",
                "NO_PROXY": "127.0.0.1",
            },
            text=True,
            capture_output=True,
            timeout=6,
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stderr, "")
        self.assertEqual(result.stdout.strip(), "{}" if event == "Stop" else "")

    def test_qoder_config_reports_lifecycle(self):
        directory = HOOK.parent.parent
        settings = json.loads((directory / "qoder" / "settings.example.json").read_text())
        for event, status in [
            ("UserPromptSubmit", "running"),
            ("Stop", "waiting_user"),
            ("UserPromptSubmit", "running"),
            ("StopFailure", "waiting_user"),
            ("SessionEnd", "succeeded"),
        ]:
            command = settings["hooks"][event][0]["hooks"][0]["command"]
            command = command.replace("/absolute/path/to/ai-todo/dsh-plugin/hooks", str(directory))
            result = subprocess.run(
                ["/bin/sh", "-c", command],
                input=json.dumps({"session_id": "qoder-fixture", "hook_event_name": event}),
                env={
                    **os.environ,
                    "QODER_HOME": self.temp.name,
                    "XDG_CONFIG_HOME": self.temp.name,
                    "TODOLIST_API_URL": self.api_url,
                    "TODOLIST_API_KEY": KEY,
                    "NO_PROXY": "127.0.0.1",
                },
                text=True,
                capture_output=True,
                timeout=6,
            )
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))
            run, = self.server.runs.values()
            self.assertEqual((run["source"], run["status"]), ("qoder", status))

    def test_opencode_plugin_reports_lifecycle(self):
        plugin = HOOK.parent.parent / "opencode" / "server.js"
        if not (plugin.parent / "node_modules" / "@opencode" / "plugin").is_dir():
            self.skipTest("Install the OpenCode 2.x plugin dependencies to exercise its entry point")
        script = """
            const { default: plugin } = await import(process.argv[1])
            const sessionID = 'open-fixture'
            let title = 'OpenCode initial title'
            const hooks = new Map()
            const disposed = new Set()
            let events
            let deliver
            const cleanup = await plugin.setup({
              location: { directory: '/work/project' },
              session: {
                get: async () => ({ title }),
                hook: async (name, callback) => {
                  hooks.set(name, callback)
                  return { dispose: async () => { disposed.add(name) } }
                },
              },
              event: {
                async *subscribe({ signal }) {
                  while (!signal.aborted) {
                    yield await new Promise(resolve => { deliver = resolve })
                    events?.()
                  }
                },
              },
            })
            const send = (type, fields = {}) => new Promise(resolve => {
              events = resolve
              deliver({ type, data: { sessionID, ...fields } })
            })
            for (const messageID of ['first', 'second']) {
              await hooks.get('prompt')({ sessionID, messageID })
              title = 'Generated title'
              await hooks.get('experimental.idle')({ sessionID })
            }
            await send('session.renamed', { title: 'Updated title' })
            await send('session.deleted')
            await cleanup()
            if (disposed.size !== 2) throw new Error('session hooks still registered')
        """
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script, plugin.as_uri()],
            env={
                **os.environ,
                "OPENCODE_CONFIG_DIR": self.temp.name,
                "XDG_CONFIG_HOME": self.temp.name,
                "TODOLIST_API_URL": self.api_url,
                "TODOLIST_API_KEY": KEY,
                "NO_PROXY": "127.0.0.1",
            },
            text=True,
            capture_output=True,
            timeout=35,
        )
        self.assertEqual((result.returncode, result.stderr), (0, ""))
        run, = self.server.runs.values()
        self.assertEqual((run["source"], run["status"], run["title"], run["version"]),
                         ("opencode", "succeeded", "Updated title", 7))

    def test_dsh_native_events_report_in_order(self):
        result = subprocess.run(
            ["node", str(Path(__file__).with_name("dsh-hook.mjs"))],
            env={
                **os.environ,
                "DSH_HOME": self.temp.name,
                "XDG_CONFIG_HOME": self.temp.name,
                "TODOLIST_API_URL": self.api_url,
                "TODOLIST_API_KEY": "",
                "NO_PROXY": "127.0.0.1",
            },
            text=True,
            capture_output=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        completed, reopened = self.server.runs.values()
        self.assertEqual(completed["source"], "dsh")
        self.assertEqual(completed["session_ref"], "dsh-fixture")
        self.assertEqual(completed["title"], "更新后的 DSH 标题")
        self.assertEqual(completed["status"], "succeeded")
        self.assertEqual(reopened["status"], "running")
        events = [attempts[0][1] for attempts in self.server.attempts.values()]
        self.assertEqual(
            [event.get("type", "start") for event in events],
            ["start", "wait", "resume", "wait", "resume", "wait", "resume", "wait",
             "rename", "finish", "start"],
        )
        self.assertEqual(
            [event["reason"] for event in events if event.get("type") == "wait"],
            ["DSH 等待用户回答", "DSH 等待用户确认", "DSH 执行被中断", "DSH 等待下一条消息"],
        )

    def test_next_prompt_after_completion_on_board_creates_a_new_run(self):
        self.event("UserPromptSubmit", turn_id="turn-1")
        self.event("Stop", turn_id="turn-1")
        (old,) = self.server.runs.values()
        directory = Path(self.temp.name) / "todolist" / "task-board-completed-runs"
        directory.mkdir()
        key = json.dumps([self.api_url, old["id"]], separators=(",", ":"))
        (directory / sha256(key.encode()).hexdigest()).touch()

        self.event("UserPromptSubmit", turn_id="turn-1")
        self.assertEqual(len(self.server.runs), 1)
        self.event("UserPromptSubmit", turn_id="turn-2")
        self.event("UserPromptSubmit", turn_id="turn-2")
        self.event("Stop", turn_id="turn-1")
        old, new = self.server.runs.values()
        self.assertEqual(old["status"], "waiting_user")
        self.assertEqual(new["status"], "running")
        self.assertEqual(new["version"], 1)
        self.assertNotEqual(old["id"], new["id"])

    def set_title(self, title):
        index = Path(self.temp.name) / "session_index.jsonl"
        with index.open("a", encoding="utf-8") as file:
            file.write(json.dumps({"id": "thread-fixture-123", "thread_name": title}) + "\n")

    def test_opening_a_session_does_not_create_or_resume_a_run(self):
        self.event("SessionStart", source="startup")
        self.assertEqual(self.server.runs, {})
        self.event("UserPromptSubmit", turn_id="turn-1")
        self.event("Stop", turn_id="turn-1")
        self.event("SessionStart", source="resume")
        (run,) = self.server.runs.values()
        self.assertEqual(run["status"], "waiting_user")
        self.event("UserPromptSubmit", turn_id="turn-2")
        self.assertEqual(run["status"], "running")

    def test_reads_title_from_local_database(self):
        database = Path(self.temp.name) / "state_5.sqlite"
        with sqlite3.connect(database) as connection:
            connection.execute("CREATE TABLE threads (id TEXT, title TEXT)")
            connection.execute("INSERT INTO threads VALUES (?, ?)", ("thread-fixture-123", "数据库标题"))
        self.event("UserPromptSubmit", turn_id="turn-1")
        (run,) = self.server.runs.values()
        self.assertEqual(run["title"], "数据库标题")
        self.set_title("索引中的新标题")
        self.event("Stop", turn_id="turn-1")
        self.assertEqual(run["title"], "索引中的新标题")

    def test_transcript_recovers_missing_stop_and_ignores_old_turn(self):
        transcript = Path(self.temp.name) / "rollout.jsonl"
        transcript.touch()
        self.event("UserPromptSubmit", turn_id="turn-1", transcript_path=str(transcript))
        (run,) = self.server.runs.values()
        # A completion from a previous turn cannot stop the current run.
        with transcript.open("a") as file:
            file.write(json.dumps({"type": "event_msg", "payload": {
                "type": "task_complete", "turn_id": "old-turn",
            }}) + "\n")
        time.sleep(2.2)
        self.assertEqual(run["status"], "running")
        self.set_title("补偿时同步标题")
        self.server.fail_events = 1
        with transcript.open("a") as file:
            file.write(json.dumps({"type": "event_msg", "payload": {
                "type": "task_complete", "turn_id": "turn-1",
            }}) + "\n")
        deadline = time.monotonic() + 8
        while (run["status"] == "running" or run["title"] != "补偿时同步标题") and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual(run["status"], "waiting_user")
        self.assertEqual(run["title"], "补偿时同步标题")
        self.assertEqual(self.server.fail_events, 0)

    def test_observer_recovers_codex_process_exit(self):
        self.event("UserPromptSubmit", turn_id="turn-1")
        transcript = Path(self.temp.name) / "rollout.jsonl"
        transcript.touch()
        result = subprocess.run(
            ["python3", str(HOOK.parent.parent / "agent-run.py"), "codex", "--watch"],
            input=json.dumps({
                "session_id": "thread-fixture-123", "turn_id": "turn-1",
                "transcript_path": str(transcript), "owner": [os.getpid(), "different-start-time"],
            }),
            env={**os.environ, "CODEX_HOME": self.temp.name,
                 "XDG_CONFIG_HOME": self.temp.name, "TODOLIST_API_URL": self.api_url,
                 "TODOLIST_API_KEY": KEY, "NO_PROXY": "127.0.0.1"},
            text=True, capture_output=True, timeout=8,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        (run,) = self.server.runs.values()
        self.assertEqual(run["status"], "waiting_user")

    def test_reports_session_title_at_creation(self):
        self.set_title("同步会话标题")
        self.event("UserPromptSubmit")
        (run,) = self.server.runs.values()
        self.assertEqual(run["title"], "同步会话标题")

    def test_renames_existing_card_on_later_hooks(self):
        self.event("UserPromptSubmit", turn_id="turn-1")
        (run,) = self.server.runs.values()
        self.assertTrue(run["title"].startswith("example-project · "))
        self.set_title("自动生成标题")
        self.event("Stop", turn_id="turn-1")
        self.assertEqual(run["title"], "自动生成标题")
        self.assertEqual(run["status"], "waiting_user")
        self.set_title("修改后的标题")
        self.event("SessionStart", source="resume")
        self.assertEqual(list(self.server.runs), [run["id"]])
        self.assertEqual(run["title"], "修改后的标题")
        self.assertEqual(run["status"], "waiting_user")

    def test_session_lifecycle(self):
        self.event("SessionStart", source="compact")
        self.assertEqual(self.server.runs, {})

        self.server.disconnect = True
        self.event("UserPromptSubmit", turn_id="turn-1", cwd=r"C:\private\path\example-project")
        self.event("UserPromptSubmit", turn_id="turn-1")
        (run,) = self.server.runs.values()
        self.assertEqual(run["version"], 1)
        self.assertEqual(run["source"], "codex")
        self.assertEqual(run["session_ref"], "thread-fixture-123")
        self.assertEqual(run["workspace_label"], "example-project")
        (attempts,) = self.server.attempts.values()
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[0], attempts[1])

        self.event("UserPromptSubmit", turn_id="turn-1", prompt="private prompt")
        self.server.conflict = True
        self.event("Stop", turn_id="turn-1", last_assistant_message="private reply")
        self.event("Stop", turn_id="turn-1")
        self.event("UserPromptSubmit", turn_id="turn-1")
        self.assertEqual(run["status"], "waiting_user")
        self.assertEqual(run["version"], 3)

        self.event("UserPromptSubmit", turn_id="turn-2")
        self.assertEqual(run["status"], "running")
        self.event("Stop", turn_id="turn-1")
        self.assertEqual(run["status"], "running")
        self.event("Interrupt", turn_id="turn-2")
        self.assertEqual(run["status"], "waiting_user")
        self.event("SessionStart", source="resume")
        self.assertEqual(run["status"], "waiting_user")
        self.assertEqual(list(self.server.runs), [run["id"]])

        self.event("SessionEnd", reason="other")
        self.event("SessionEnd", reason="other")
        self.assertEqual(run["status"], "succeeded")
        self.assertEqual(run["version"], 6)

        self.event("SessionStart", source="resume")
        self.event("UserPromptSubmit", turn_id="turn-3")
        old, new = self.server.runs.values()
        self.assertEqual(old["status"], "succeeded")
        self.assertEqual(new["status"], "running")
        self.assertNotEqual(old["id"], new["id"])
        serialized = json.dumps(dict(self.server.attempts))
        self.assertNotIn("private prompt", serialized)
        self.assertNotIn("private reply", serialized)
        self.assertNotIn("/private/path", serialized)


if __name__ == "__main__":
    unittest.main()

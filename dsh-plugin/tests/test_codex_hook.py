"""Exercise the hook via the real todo CLI and an isolated fixture API."""

from collections import defaultdict
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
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

    def test_reports_session_title_at_creation(self):
        self.set_title("同步会话标题")
        self.event("SessionStart")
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
        self.assertEqual(run["status"], "running")

    def test_session_lifecycle(self):
        self.event("SessionStart", source="compact")
        self.assertEqual(self.server.runs, {})

        self.server.disconnect = True
        self.event("SessionStart", source="startup", cwd=r"C:\private\path\example-project")
        self.event("SessionStart", source="startup")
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
        self.assertEqual(run["status"], "running")
        self.assertEqual(list(self.server.runs), [run["id"]])

        self.event("SessionEnd", reason="other")
        self.event("SessionEnd", reason="other")
        self.assertEqual(run["status"], "succeeded")
        self.assertEqual(run["version"], 7)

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

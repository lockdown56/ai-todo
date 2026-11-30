"""Exercise the DSH hook's mid-turn wait reporting through the real todo CLI.

The fixture API is shared with the Codex hook tests: it records each event and
updates the run status the same way the AI 清单 server does.
"""

from collections import defaultdict
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from http.server import ThreadingHTTPServer

from test_codex_hook import AgentAPI, KEY

HOOK = Path(__file__).resolve().parents[1] / "hooks" / "dsh" / "task-board-agent-run.sh"


class DshHookTest(unittest.TestCase):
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
                "session_id": "dsh-fixture-session",
                "cwd": "/private/path/example-project",
                **payload,
            }),
            env={
                **os.environ,
                "DSH_HOME": self.temp.name,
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
        self.assertEqual(result.stdout, "")

    def status(self):
        self.assertEqual(len(self.server.runs), 1)
        return next(iter(self.server.runs.values()))["status"]

    def bodies(self, kind):
        return [
            body
            for entries in self.server.attempts.values()
            for _, body in entries
            if body.get("type") == kind
        ]

    def count(self):
        return sum(len(entries) for entries in self.server.attempts.values())

    def test_mid_turn_wait_and_resume(self):
        self.event("UserPromptSubmit", turn_id="turn-1", title="DSH 会话")
        self.assertEqual(self.status(), "running")

        self.event("WaitUser", turn_id="turn-1", reason="DSH 等待用户回答")
        self.assertEqual(self.status(), "waiting_user")
        self.assertEqual(self.bodies("wait")[-1]["reason"], "DSH 等待用户回答")

        self.event("ResumeUser", turn_id="turn-1")
        self.assertEqual(self.status(), "running")

        # A turn end still pauses for the next message.
        self.event("Stop", turn_id="turn-1")
        self.assertEqual(self.status(), "waiting_user")
        self.assertEqual(self.bodies("wait")[-1]["reason"], "DSH 等待下一条消息")

        # A late wait or resume from the closed turn changes nothing.
        before = self.count()
        self.event("WaitUser", turn_id="turn-1", reason="DSH 等待用户回答")
        self.event("ResumeUser", turn_id="turn-1")
        self.assertEqual(self.count(), before)
        self.assertEqual(self.status(), "waiting_user")

        # The next prompt resumes the card and its waits use the new turn.
        self.event("UserPromptSubmit", turn_id="turn-2", title="DSH 会话")
        self.assertEqual(self.status(), "running")
        self.event("WaitUser", turn_id="turn-2", reason="DSH 等待用户回答")
        self.assertEqual(self.status(), "waiting_user")

        # Stopping while the card already waits for the user is not a second event.
        before = self.count()
        self.event("Stop", turn_id="turn-2")
        self.assertEqual(self.count(), before)
        self.assertEqual(self.status(), "waiting_user")

        self.event("SessionEnd")
        self.assertEqual(self.status(), "succeeded")


if __name__ == "__main__":
    unittest.main()

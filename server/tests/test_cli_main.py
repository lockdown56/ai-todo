import json
from unittest.mock import MagicMock, patch
from uuid import UUID

import httpx
import pytest
from typer.testing import CliRunner

from app.cli.auth_store import get_session, save_session
from app.cli.client import ApiClient
from app.cli.main import app

runner = CliRunner()
TASK_ID = "00000000-0000-4000-8000-000000000001"
LIST_ID = UUID("00000000-0000-4000-8000-000000000002")
SMART_LIST_ID = UUID("00000000-0000-4000-8000-000000000003")
GROUP_ID = UUID("00000000-0000-4000-8000-000000000004")
TAG_ID = UUID("00000000-0000-4000-8000-000000000005")


def _mock_client():
    client = MagicMock()
    client.__enter__ = MagicMock(return_value=client)
    client.__exit__ = MagicMock(return_value=None)
    return client


def test_root_help_describes_command_shape_and_current_resources():
    result = runner.invoke(app, ["--help"], prog_name="todo", terminal_width=200)

    assert result.exit_code == 0
    assert "Usage: todo [GLOBAL_OPTIONS] RESOURCE COMMAND [ARGS]..." in result.stdout
    for resource in ("auth", "api-key", "list", "group", "smart-list", "task", "tag", "item"):
        assert resource in result.stdout
    assert "全局选项可放在资源命令前或最终子命令后" in result.stdout


def test_task_create_help_lists_recurrence_options():
    result = runner.invoke(
        app,
        ["task", "create", "--help"],
        prog_name="todo",
        terminal_width=200,
        env={"COLUMNS": "200"},
    )

    assert result.exit_code == 0
    assert "--recurrence-start" in result.stdout
    assert "--recurrence-weekday" in result.stdout
    assert "--recurrence-monthday" in result.stdout
    assert "--reminder-offset-minutes" in result.stdout
    assert "可放在资源命令前或本命令后" in result.stdout


@pytest.mark.parametrize(
    "args",
    [
        ["--output", "jsonl", "task", "ls"],
        ["task", "ls", "--output", "jsonl"],
        ["task", "--output=jsonl", "ls"],
    ],
)
def test_global_output_option_is_accepted_at_any_command_level(args):
    fake = _mock_client()
    fake.get.return_value = {"items": [], "next_cursor": None}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, args)

    assert result.exit_code == 0
    assert json.loads(result.stdout)["type"] == "meta"


def test_global_version_is_accepted_after_command():
    result = runner.invoke(app, ["health", "--version"])

    assert result.exit_code == 0
    assert result.stdout == "todo 0.1.0\n"


def test_api_client_refreshes_saved_session_and_retries_request():
    unauthorized = httpx.Response(
        401,
        json={"error": {"code": "TOKEN_EXPIRED", "message": "expired"}},
        request=httpx.Request("GET", "http://test/api/v1/tasks"),
    )
    success = httpx.Response(
        200,
        json={"items": [], "next_cursor": None},
        request=httpx.Request("GET", "http://test/api/v1/tasks"),
    )
    refreshed = {
        "access_token": "new-access",
        "expires_at": "2026-07-14T00:00:00Z",
        "refresh_token": "new-refresh",
        "refresh_expires_at": "2026-08-13T00:00:00Z",
        "user": {"username": "admin"},
    }
    refresh_response = httpx.Response(
        200,
        json=refreshed,
        request=httpx.Request("POST", "http://test/api/v1/auth/refresh"),
    )
    persisted = MagicMock()
    client = ApiClient(
        "http://test",
        8,
        "old-access",
        refresh_token="old-refresh",
        on_refresh=persisted,
    )
    transport = MagicMock()
    transport.request.side_effect = [unauthorized, success]
    transport.post.return_value = refresh_response
    transport.headers = {}
    transport.close = MagicMock()
    client._client = transport

    result = client.get("/api/v1/tasks")

    assert result == {"items": [], "next_cursor": None}
    transport.post.assert_called_once_with(
        "/api/v1/auth/refresh", json={"refresh_token": "old-refresh"}
    )
    assert transport.headers["Authorization"] == "Bearer new-access"
    persisted.assert_called_once_with(refreshed)


def test_auth_login_saves_refresh_session(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    fake = _mock_client()
    fake.post.return_value = {
        "access_token": "access",
        "expires_at": "2026-07-14T00:00:00Z",
        "refresh_token": "refresh",
        "refresh_expires_at": "2026-08-13T00:00:00Z",
        "user": {"username": "admin"},
    }

    with patch("app.cli.main.ApiClient", return_value=fake):
        result = runner.invoke(
            app, ["auth", "login", "--username", "admin", "--password", "secret"]
        )

    assert result.exit_code == 0
    session = get_session("http://127.0.0.1:8000")
    assert session["refresh_token"] == "refresh"
    assert session["refresh_expires_at"] == "2026-08-13T00:00:00Z"
    assert session["credential_type"] == "jwt"


def test_auth_login_with_api_key_validates_and_saves_credential(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    fake = _mock_client()
    fake.get.return_value = {
        "id": "00000000-0000-4000-8000-000000000001",
        "username": "admin",
        "display_name": "管理员",
    }

    with patch("app.cli.main.ApiClient", return_value=fake) as client_class:
        result = runner.invoke(app, ["auth", "login", "--api-key", "tdl_secretvalue"])

    assert result.exit_code == 0
    client_class.assert_called_once_with(
        "http://127.0.0.1:8000",
        8.0,
        "tdl_secretvalue",
        auth_hint=False,
    )
    fake.get.assert_called_once_with("/api/v1/auth/me")
    session = get_session("http://127.0.0.1:8000")
    assert session == {
        "credential_type": "api_key",
        "api_key": "tdl_secretvalue",
        "user": fake.get.return_value,
        "expires_at": None,
    }
    payload = json.loads(result.stdout)["data"]
    assert payload["credential_type"] == "api_key"
    assert "api_key" not in payload


def test_saved_api_key_is_used_by_following_commands(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    save_session(
        "http://127.0.0.1:8000",
        {
            "credential_type": "api_key",
            "api_key": "tdl_savedkey",
            "user": {"username": "admin"},
            "expires_at": None,
        },
    )
    captured = {}

    def capture_make_client(ctx):
        from app.cli.main import _get_token

        captured["token"] = _get_token(ctx)
        fake = _mock_client()
        fake.get.return_value = {"items": [], "next_cursor": None}
        return fake

    with patch("app.cli.main._make_client", side_effect=capture_make_client):
        result = runner.invoke(app, ["task", "ls"])

    assert result.exit_code == 0
    assert captured["token"] == "tdl_savedkey"


def test_auth_status_reports_saved_api_key_login(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    save_session(
        "http://127.0.0.1:8000",
        {
            "credential_type": "api_key",
            "api_key": "tdl_savedkey",
            "user": {"username": "admin"},
            "expires_at": None,
        },
    )
    fake = _mock_client()
    fake.get.return_value = {
        "id": "00000000-0000-4000-8000-000000000001",
        "username": "admin",
        "display_name": "管理员",
    }

    with patch("app.cli.main.ApiClient", return_value=fake) as client_class:
        result = runner.invoke(app, ["auth", "status"])

    assert result.exit_code == 0
    client_class.assert_called_once_with(
        "http://127.0.0.1:8000",
        8.0,
        "tdl_savedkey",
    )
    payload = json.loads(result.stdout)["data"]
    assert payload["api_url"] == "http://127.0.0.1:8000"
    assert payload["credential_type"] == "api_key"
    assert payload["expires_at"] is None


def test_auth_login_rejects_api_key_with_password_credentials():
    result = runner.invoke(
        app,
        [
            "auth",
            "login",
            "--api-key",
            "tdl_secretvalue",
            "--username",
            "admin",
            "--password",
            "secret",
        ],
    )

    assert result.exit_code == 2
    assert json.loads(result.stderr)["error"]["code"] == "CLI_USAGE_ERROR"


def test_auth_logout_revokes_refresh_token_before_removing_session(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    api_url = "http://127.0.0.1:8000"
    save_session(
        api_url,
        {
            "access_token": "access",
            "expires_at": "2026-07-14T00:00:00Z",
            "refresh_token": "refresh",
            "refresh_expires_at": "2026-08-13T00:00:00Z",
            "user": {"username": "admin"},
        },
    )
    fake = _mock_client()
    fake.post.return_value = None

    with patch("app.cli.main.ApiClient", return_value=fake):
        result = runner.invoke(app, ["auth", "logout"])

    assert result.exit_code == 0
    fake.post.assert_called_once_with("/api/v1/auth/logout", json={"refresh_token": "refresh"})
    assert get_session(api_url) is None


def test_auth_logout_only_removes_saved_api_key_locally(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    api_url = "http://127.0.0.1:8000"
    save_session(
        api_url,
        {
            "credential_type": "api_key",
            "api_key": "tdl_savedkey",
            "user": {"username": "admin"},
            "expires_at": None,
        },
    )

    with patch("app.cli.main.ApiClient") as client_class:
        result = runner.invoke(app, ["auth", "logout"])

    assert result.exit_code == 0
    client_class.assert_not_called()
    assert get_session(api_url) is None


def test_task_list_completed_status_for_named_list():
    fake = _mock_client()
    fake.get.return_value = {"items": [], "next_cursor": None}

    with (
        patch("app.cli.main._make_client", return_value=fake),
        patch("app.cli.main.resolve_list", return_value=LIST_ID),
    ):
        result = runner.invoke(app, ["task", "ls", "--list", "工作", "--status", "completed"])

    assert result.exit_code == 0
    fake.get.assert_called_once_with(
        "/api/v1/tasks",
        params={
            "sort": "manual",
            "limit": 100,
            "list_id": str(LIST_ID),
            "status": 2,
        },
    )


def test_task_list_status_cannot_be_used_with_view():
    result = runner.invoke(app, ["task", "ls", "--view", "today", "--status", "completed"])

    assert result.exit_code == 2
    assert json.loads(result.stderr)["error"]["code"] == "CLI_USAGE_ERROR"


def test_task_create_weekly_recurrence_maps_readable_weekday():
    fake = _mock_client()
    fake.post.return_value = {"id": TASK_ID}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(
            app,
            [
                "task",
                "create",
                "--title",
                "周报",
                "--recurrence",
                "weekly",
                "--recurrence-start",
                "2026-07-13",
                "--recurrence-end",
                "2026-12-31",
                "--recurrence-weekday",
                "mon",
                "--reminder-offset-minutes",
                "30",
            ],
        )

    assert result.exit_code == 0
    fake.post.assert_called_once_with(
        "/api/v1/tasks",
        json={
            "title": "周报",
            "recurrence_type": "weekly",
            "recurrence_start_date": "2026-07-13",
            "recurrence_end_date": "2026-12-31",
            "recurrence_weekday": 0,
            "reminder_offset_minutes": 30,
        },
    )


@pytest.mark.parametrize(
    ("extra_args", "message"),
    [
        (["--recurrence", "daily"], "--recurrence-start"),
        (
            ["--recurrence", "weekly", "--recurrence-start", "2026-07-13"],
            "--recurrence-weekday",
        ),
        (
            ["--recurrence", "monthly", "--recurrence-start", "2026-07-13"],
            "--recurrence-monthday",
        ),
        (["--recurrence-start", "2026-07-13"], "--recurrence"),
    ],
)
def test_task_create_recurrence_requires_complete_rule(extra_args, message):
    result = runner.invoke(app, ["task", "create", "--title", "任务", *extra_args])

    assert result.exit_code == 2
    assert message in json.loads(result.stderr)["error"]["message"]


def test_task_create_rejects_recurrence_end_before_start():
    result = runner.invoke(
        app,
        [
            "task",
            "create",
            "--title",
            "任务",
            "--recurrence",
            "daily",
            "--recurrence-start",
            "2026-07-13",
            "--recurrence-end",
            "2026-07-12",
        ],
    )

    assert result.exit_code == 2
    assert "不得早于" in json.loads(result.stderr)["error"]["message"]


def test_task_update_can_clear_recurrence():
    fake = _mock_client()
    fake.patch.return_value = {"id": TASK_ID}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["task", "update", TASK_ID, "--clear-recurrence"])

    assert result.exit_code == 0
    fake.patch.assert_called_once_with(
        f"/api/v1/tasks/{TASK_ID}",
        json={
            "recurrence_type": None,
            "recurrence_start_date": None,
            "recurrence_end_date": None,
            "recurrence_weekday": None,
            "recurrence_monthday": None,
            "reminder_offset_minutes": None,
        },
    )


def test_task_update_rejects_clear_recurrence_with_rule_fields():
    result = runner.invoke(
        app,
        [
            "task",
            "update",
            TASK_ID,
            "--clear-recurrence",
            "--recurrence-end",
            "2026-12-31",
        ],
    )

    assert result.exit_code == 2
    assert "不能与其他循环参数" in json.loads(result.stderr)["error"]["message"]


@pytest.mark.parametrize(
    ("value", "expected"),
    [("todo", 0), ("doing", 1), ("review", 3), ("DOING", 1)],
)
def test_task_update_status_maps_workflow_value(value, expected):
    fake = _mock_client()
    fake.patch.return_value = {"id": TASK_ID}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["task", "update", TASK_ID, "--status", value])

    assert result.exit_code == 0
    fake.patch.assert_called_once_with(f"/api/v1/tasks/{TASK_ID}", json={"status": expected})


def test_task_update_status_rejects_done_with_complete_command():
    result = runner.invoke(app, ["task", "update", TASK_ID, "--status", "done"])

    assert result.exit_code == 2
    error = json.loads(result.stderr)["error"]
    assert error["code"] == "CLI_USAGE_ERROR"
    assert "todo task complete" in error["message"]


def test_task_update_status_rejects_unknown_value():
    result = runner.invoke(app, ["task", "update", TASK_ID, "--status", "blocked"])

    assert result.exit_code == 2
    message = json.loads(result.stderr)["error"]["message"]
    assert "可选" in message
    assert "doing" in message


def test_task_update_status_cannot_be_combined_with_input(tmp_path):
    input_file = tmp_path / "task.json"
    input_file.write_text(json.dumps({"title": "任务"}))

    result = runner.invoke(
        app,
        ["task", "update", TASK_ID, "--status", "doing", "--input", str(input_file)],
    )

    assert result.exit_code == 2
    error = json.loads(result.stderr)["error"]
    assert error["code"] == "CLI_USAGE_ERROR"
    assert "--input" in error["message"]


def test_smart_list_ls_lists_smart_lists():
    fake = _mock_client()
    fake.get.return_value = [{"id": str(SMART_LIST_ID), "name": "重点汇总"}]

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["smart-list", "ls"])

    assert result.exit_code == 0
    fake.get.assert_called_once_with("/api/v1/smart-lists")
    assert json.loads(result.stdout)["data"][0]["name"] == "重点汇总"


def test_smart_list_get_resolves_uuid_and_name():
    fake = _mock_client()
    fake.get.return_value = [
        {"id": str(SMART_LIST_ID), "name": "Work Summary"},
        {"id": "00000000-0000-4000-8000-000000000006", "name": "其它"},
    ]

    with patch("app.cli.main._make_client", return_value=fake):
        by_uuid = runner.invoke(app, ["smart-list", "get", str(SMART_LIST_ID)])

    assert by_uuid.exit_code == 0
    assert json.loads(by_uuid.stdout)["data"]["id"] == str(SMART_LIST_ID)
    assert fake.get.call_count == 1

    fake.reset_mock()
    with patch("app.cli.main._make_client", return_value=fake):
        by_name = runner.invoke(app, ["smart-list", "get", "work summary"])

    assert by_name.exit_code == 0
    assert json.loads(by_name.stdout)["data"]["id"] == str(SMART_LIST_ID)


def test_smart_list_get_rejects_ambiguous_name():
    fake = _mock_client()
    fake.get.return_value = [
        {"id": str(SMART_LIST_ID), "name": "重复名称"},
        {"id": "00000000-0000-4000-8000-000000000006", "name": "重复名称"},
    ]

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["smart-list", "get", "重复名称"])

    assert result.exit_code == 2
    assert json.loads(result.stderr)["error"]["code"] == "AMBIGUOUS_SELECTOR"


def test_smart_list_get_rejects_unknown_name():
    fake = _mock_client()
    fake.get.return_value = []

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["smart-list", "get", "不存在"])

    assert result.exit_code == 8
    assert json.loads(result.stderr)["error"]["code"] == "SMART_LIST_NOT_FOUND"


def test_smart_list_create_passes_json_input_through():
    payload = {
        "name": "JSON 汇总",
        "color": "#123456",
        "source_list_ids": [str(LIST_ID)],
        "source_group_ids": [str(GROUP_ID)],
        "filters": {
            "statuses": ["active"],
            "priorities": [5],
            "tag_ids": [str(TAG_ID)],
            "date": None,
        },
    }
    fake = _mock_client()
    fake.post.return_value = {"id": str(SMART_LIST_ID)}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(
            app,
            [
                "smart-list",
                "create",
                "--input",
                "-",
            ],
            input=json.dumps(payload),
        )

    assert result.exit_code == 0
    fake.get.assert_not_called()
    fake.post.assert_called_once_with("/api/v1/smart-lists", json=payload)


def test_smart_list_create_resolves_group_name_and_filters():
    fake = _mock_client()
    fake.get.return_value = [{"id": str(GROUP_ID), "name": "工作分组"}]
    fake.post.return_value = {"id": str(SMART_LIST_ID)}

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(
            app,
            [
                "smart-list",
                "create",
                "--name",
                "汇总",
                "--color",
                "#123456",
                "--source-list",
                str(LIST_ID),
                "--source-group",
                "工作分组",
                "--status",
                "completed",
                "--status",
                "active",
                "--priority",
                "high",
                "--priority",
                "3",
                "--tag",
                str(TAG_ID),
                "--date-mode",
                "range",
                "--date-start",
                "2026-11-01",
                "--date-end",
                "2026-11-30",
            ],
        )

    assert result.exit_code == 0
    fake.get.assert_called_once_with("/api/v1/list-groups")
    fake.post.assert_called_once_with(
        "/api/v1/smart-lists",
        json={
            "name": "汇总",
            "color": "#123456",
            "source_list_ids": [str(LIST_ID)],
            "source_group_ids": [str(GROUP_ID)],
            "filters": {
                "statuses": ["completed", "active"],
                "priorities": [5, 3],
                "tag_ids": [str(TAG_ID)],
                "date": {"mode": "range", "start": "2026-11-01", "end": "2026-11-30"},
            },
        },
    )


def test_smart_list_create_defaults_filter_status_and_keeps_filters_absent():
    fake = _mock_client()
    fake.post.return_value = {"id": str(SMART_LIST_ID)}

    with patch("app.cli.main._make_client", return_value=fake):
        without_filters = runner.invoke(
            app,
            ["smart-list", "create", "--name", "无筛选", "--source-list", str(LIST_ID)],
        )
        with_priority = runner.invoke(
            app,
            [
                "smart-list",
                "create",
                "--name",
                "默认状态",
                "--source-list",
                str(LIST_ID),
                "--priority",
                "low",
            ],
        )

    assert without_filters.exit_code == 0
    assert with_priority.exit_code == 0
    assert fake.post.call_args_list[0].kwargs["json"] == {
        "name": "无筛选",
        "source_list_ids": [str(LIST_ID)],
    }
    assert fake.post.call_args_list[1].kwargs["json"]["filters"] == {
        "statuses": ["active"],
        "priorities": [1],
        "tag_ids": [],
        "date": None,
    }


def test_smart_list_create_requires_sources_without_input():
    result = runner.invoke(app, ["smart-list", "create", "--name", "缺少来源"])

    assert result.exit_code == 2
    error = json.loads(result.stderr)["error"]
    assert error["code"] == "CLI_USAGE_ERROR"
    assert "--source-list" in error["message"]


def test_smart_list_create_rejects_input_with_business_flags(tmp_path):
    input_file = tmp_path / "smart-list.json"
    input_file.write_text(json.dumps({"name": "JSON"}))

    result = runner.invoke(
        app,
        ["smart-list", "create", "--name", "冲突", "--input", str(input_file)],
    )

    assert result.exit_code == 2
    error = json.loads(result.stderr)["error"]
    assert error["code"] == "CLI_USAGE_ERROR"
    assert "--input" in error["message"]


@pytest.mark.parametrize(
    ("extra_args", "message"),
    [
        (["--date-mode", "range", "--date-start", "2026-11-01"], "--date-end"),
        (
            ["--date-mode", "range", "--date-start", "2026-11-30", "--date-end", "2026-11-01"],
            "不得早于",
        ),
        (["--date-start", "2026-11-01"], "--date-mode range"),
        (["--date-mode", "weekly"], "无效的日期模式"),
    ],
)
def test_smart_list_create_validates_filter_dates(extra_args, message):
    result = runner.invoke(
        app,
        ["smart-list", "create", "--name", "日期", "--source-list", str(LIST_ID), *extra_args],
    )

    assert result.exit_code == 2
    assert message in json.loads(result.stderr)["error"]["message"]


def test_smart_list_update_by_name_and_filters():
    fake = _mock_client()
    fake.get.return_value = [{"id": str(SMART_LIST_ID), "name": "Work Summary"}]
    fake.patch.return_value = {"id": str(SMART_LIST_ID)}

    with patch("app.cli.main._make_client", return_value=fake):
        by_name = runner.invoke(
            app,
            ["smart-list", "update", "work summary", "--name", "新名字"],
        )

    assert by_name.exit_code == 0
    fake.get.assert_called_once_with("/api/v1/smart-lists")
    fake.patch.assert_called_once_with(
        f"/api/v1/smart-lists/{SMART_LIST_ID}", json={"name": "新名字"}
    )

    fake.reset_mock()
    fake.patch.return_value = {"id": str(SMART_LIST_ID)}
    with patch("app.cli.main._make_client", return_value=fake):
        with_filters = runner.invoke(
            app,
            [
                "smart-list",
                "update",
                str(SMART_LIST_ID),
                "--status",
                "active",
                "--priority",
                "medium",
            ],
        )

    assert with_filters.exit_code == 0
    fake.patch.assert_called_once_with(
        f"/api/v1/smart-lists/{SMART_LIST_ID}",
        json={
            "filters": {
                "statuses": ["active"],
                "priorities": [3],
                "tag_ids": [],
                "date": None,
            }
        },
    )


def test_smart_list_update_passes_json_input_and_supports_sources(tmp_path):
    payload = {
        "filters": {"statuses": ["completed"]},
        "source_group_ids": [str(GROUP_ID)],
    }
    input_file = tmp_path / "smart-list-update.json"
    input_file.write_text(json.dumps(payload))
    fake = _mock_client()
    fake.patch.return_value = {"id": str(SMART_LIST_ID)}

    with patch("app.cli.main._make_client", return_value=fake):
        with_input = runner.invoke(
            app,
            ["smart-list", "update", str(SMART_LIST_ID), "--input", str(input_file)],
        )
        with_sources = runner.invoke(
            app,
            [
                "smart-list",
                "update",
                str(SMART_LIST_ID),
                "--source-list",
                str(LIST_ID),
                "--source-group",
                str(GROUP_ID),
            ],
        )

    assert with_input.exit_code == 0
    fake.patch.assert_any_call(f"/api/v1/smart-lists/{SMART_LIST_ID}", json=payload)
    assert with_sources.exit_code == 0
    fake.patch.assert_any_call(
        f"/api/v1/smart-lists/{SMART_LIST_ID}",
        json={
            "source_list_ids": [str(LIST_ID)],
            "source_group_ids": [str(GROUP_ID)],
        },
    )


def test_smart_list_update_requires_a_change():
    fake = _mock_client()

    with patch("app.cli.main._make_client", return_value=fake):
        result = runner.invoke(app, ["smart-list", "update", str(SMART_LIST_ID)])

    assert result.exit_code == 2
    assert json.loads(result.stderr)["error"]["code"] == "CLI_USAGE_ERROR"
    fake.patch.assert_not_called()


def test_smart_list_delete_requires_confirmation_and_calls_api():
    fake = _mock_client()

    with patch("app.cli.main._make_client", return_value=fake):
        without_yes = runner.invoke(app, ["smart-list", "delete", str(SMART_LIST_ID)])
        with_yes = runner.invoke(app, ["smart-list", "delete", str(SMART_LIST_ID), "--yes"])

    assert without_yes.exit_code == 2
    assert json.loads(without_yes.stderr)["error"]["code"] == "CONFIRMATION_REQUIRED"
    assert with_yes.exit_code == 0
    fake.delete.assert_called_once_with(f"/api/v1/smart-lists/{SMART_LIST_ID}")
    assert json.loads(with_yes.stdout)["data"] == {
        "id": str(SMART_LIST_ID),
        "deleted": True,
        "permanent": True,
    }


def test_task_list_smart_list_selector_maps_to_params():
    fake = _mock_client()
    fake.get.return_value = {"items": [], "next_cursor": None}

    with (
        patch("app.cli.main._make_client", return_value=fake),
        patch("app.cli.main.resolve_smart_list", return_value=SMART_LIST_ID),
    ):
        result = runner.invoke(app, ["task", "ls", "--smart-list", "重点汇总"])

    assert result.exit_code == 0
    fake.get.assert_called_once_with(
        "/api/v1/tasks",
        params={
            "sort": "manual",
            "limit": 100,
            "smart_list_id": str(SMART_LIST_ID),
        },
    )


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (["--smart-list", "汇总", "--view", "today"], "--smart-list 和 --view 互斥"),
        (["--smart-list", "汇总", "--list", "工作"], "--smart-list 和 --list 互斥"),
        (
            ["--smart-list", "汇总", "--status", "completed"],
            "--status 仅可与 --list 一起使用",
        ),
    ],
)
def test_task_list_smart_list_selector_conflicts(args, message):
    result = runner.invoke(app, ["task", "ls", *args])

    assert result.exit_code == 2
    error = json.loads(result.stderr)["error"]
    assert error["code"] == "CLI_USAGE_ERROR"
    assert message in error["message"]

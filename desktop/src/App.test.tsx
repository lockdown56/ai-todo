import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import App from "./App";
import { inbox, makeTask, server, workList } from "./test/server";

function HistoryProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return <div hidden>
    <span data-testid="history-location">{location.pathname}{location.search}</span>
    <button data-testid="history-back" type="button" onClick={() => navigate(-1)}>测试返回</button>
  </div>;
}

function renderApp(path = "/view/inbox", historyEntries?: string[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={historyEntries || [path]}
        initialIndex={historyEntries ? historyEntries.length - 1 : undefined}
      >
        <App />
        {historyEntries && <HistoryProbe />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

async function openDetailTitleEditor(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "编辑任务标题" }));
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "任务标题" });
}

describe("AI 清单 app", () => {
  it("does not add task details to the return history", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox", ["/view/all", "/view/inbox"]);

    await user.click(await screen.findByText("编写测试"));
    expect(screen.getByTestId("history-location")).toHaveTextContent("/view/inbox?task=");
    await user.click(screen.getByTestId("history-back"));

    expect(await screen.findByRole("heading", { name: "全部" })).toBeInTheDocument();
    expect(screen.getByTestId("history-location")).toHaveTextContent("/view/all");
  });

  it("does not add closing task details to the return history", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox", ["/view/all", "/view/inbox"]);

    await user.click(await screen.findByText("编写测试"));
    await user.click(await screen.findByRole("button", { name: "关闭任务详情" }));
    expect(screen.getByTestId("history-location")).toHaveTextContent("/view/inbox");
    await user.click(screen.getByTestId("history-back"));

    expect(await screen.findByRole("heading", { name: "全部" })).toBeInTheDocument();
  });

  it("requires login and authenticates with the configured account", async () => {
    localStorage.clear();
    const user = userEvent.setup();
    renderApp("/view/inbox");

    expect(await screen.findByRole("heading", { name: "登录 AI 清单" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "用户名" }), "admin");
    await user.type(screen.getByLabelText("密码"), "wrong");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByText("用户名或密码错误")).toBeInTheDocument();

    await user.clear(screen.getByLabelText("密码"));
    await user.type(screen.getByLabelText("密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBe("test-access-token");
    expect(localStorage.getItem("todolist-refresh-token")).toBe("test-refresh-token");
  });

  it("refreshes an expired access token before loading the workspace", async () => {
    localStorage.setItem("todolist-access-expires-at", "2026-06-18T08:00:00Z");
    renderApp();

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBe("test-access-token-2");
    expect(localStorage.getItem("todolist-refresh-token")).toBe("test-refresh-token-2");
  });

  it("clears the session when refresh token rotation is rejected", async () => {
    localStorage.setItem("todolist-access-expires-at", "2026-06-18T08:00:00Z");
    localStorage.setItem("todolist-refresh-token", "stale-refresh-token");
    renderApp();

    expect(await screen.findByRole("heading", { name: "登录 AI 清单" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBeNull();
    expect(localStorage.getItem("todolist-refresh-token")).toBeNull();
  });

  it("clears the session and returns to login on an authenticated 401", async () => {
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/auth/me", () =>
        HttpResponse.json(
          { error: { code: "TOKEN_EXPIRED", message: "登录已过期，请重新登录", fields: null } },
          { status: 401 },
        ),
      ),
    );
    renderApp();

    expect(await screen.findByRole("heading", { name: "登录 AI 清单" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBeNull();
    expect(localStorage.getItem("todolist-refresh-token")).toBeNull();
  });

  it("opens the personal center and logs out completely", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole("button", { name: "个人中心" }));
    expect(await screen.findByRole("heading", { name: "个人中心" })).toBeInTheDocument();
    expect(screen.getByText("默认用户")).toBeInTheDocument();
    expect(screen.getByText("@admin")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "退出登录" }));

    expect(await screen.findByRole("heading", { name: "登录 AI 清单" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBeNull();
    expect(localStorage.getItem("todolist-refresh-token")).toBeNull();
    expect(localStorage.getItem("todolist-auth-user")).toBeNull();
  });

  it("renders the three-column shell and persists sidebar collapse", async () => {
    const user = userEvent.setup();
    const { container } = renderApp();

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(await screen.findByText("编写测试")).toBeInTheDocument();
    expect(container.querySelector(".app-shell")).not.toHaveClass("detail-hidden");
    expect(screen.getByText("选择一个任务查看详情")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    expect(localStorage.getItem("todo-sidebar-collapsed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "展开侧栏" }));

    expect(localStorage.getItem("todo-sidebar-collapsed")).toBe("false");
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();
  });

  it("refreshes the current desktop task view from the header", async () => {
    let showRemoteUpdate = false;
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("view") === "inbox") {
          return HttpResponse.json({
            items: [
              makeTask({
                title: showRemoteUpdate ? "远端更新任务" : "编写测试",
              }),
            ],
            next_cursor: null,
          });
        }
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText("编写测试")).toBeInTheDocument();

    showRemoteUpdate = true;
    await user.click(screen.getByRole("button", { name: "刷新" }));

    expect(await screen.findByText("远端更新任务")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("编写测试")).not.toBeInTheDocument());
  });

  it("hides the empty detail panel when the layout switches to a drawer", async () => {
    setWindowWidth(1000);
    const { container } = renderApp();

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(container.querySelector(".app-shell")).toHaveClass("detail-drawer", "detail-hidden");
  });

  it("quick-adds a task and opens its detail panel", async () => {
    const user = userEvent.setup();
    renderApp();

    const input = await screen.findByRole("textbox", { name: "快速添加任务" });
    await user.type(input, "新增任务{enter}");

    expect((await screen.findAllByText("新增任务")).length).toBeGreaterThan(0);
    expect(await screen.findByText("任务详情")).toBeInTheDocument();
  });

  it("edits a task title directly from the task list", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByText("编写测试"));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "编辑任务标题" });
    expect(input).toHaveFocus();
    expect(await screen.findByText("任务详情")).toBeInTheDocument();
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);

    await user.clear(input);
    await user.type(input, "更新测试任务");
    await user.tab();

    expect((await screen.findAllByText("更新测试任务")).length).toBeGreaterThan(0);
  });

  it("creates a real task row on Enter and keeps the new task selected", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByText("编写测试"));
    await user.keyboard("{Enter}");

    const newTaskInput = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "编辑任务标题",
    });
    await waitFor(() => expect(newTaskInput).toHaveFocus());
    expect(newTaskInput).toHaveValue("");
    expect(screen.getAllByRole("checkbox", { name: "完成任务" })).toHaveLength(2);
    expect(screen.queryByRole("textbox", { name: "新任务标题" })).not.toBeInTheDocument();
    await user.type(newTaskInput, "下一条任务{Enter}");

    expect(await screen.findByText("下一条任务")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "编辑任务标题" })).toHaveValue("");
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "编辑任务标题" })).toHaveFocus(),
    );
    expect(screen.getAllByRole("checkbox", { name: "完成任务" })).toHaveLength(3);
  });

  it("deletes an empty selected task on Backspace and focuses the previous task", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByText("编写测试"));
    await user.keyboard("{Enter}");
    const emptyTask = await screen.findByRole("textbox", { name: "编辑任务标题" });
    expect(emptyTask).toHaveValue("");
    await waitFor(() => expect(emptyTask).toHaveFocus());

    await user.keyboard("{Backspace}");

    await waitFor(() => {
      const previousTask = screen.getByRole<HTMLInputElement>("textbox", {
        name: "编辑任务标题",
      });
      expect(previousTask).toHaveValue("编写测试");
      expect(previousTask).toHaveFocus();
      expect(screen.getAllByRole("checkbox", { name: "完成任务" })).toHaveLength(1);
    });
  });

  it("switches smart-list routes without losing the shell", async () => {
    const user = userEvent.setup();
    renderApp();

    await screen.findByText("编写测试");
    await user.click(screen.getByRole("button", { name: "今天" }));

    expect(await screen.findByRole("heading", { name: "今天" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "任务导航" })).toBeInTheDocument();
  });

  it("groups completed smart-list tasks after active tasks", async () => {
    const smartListId = "00000000-0000-4000-8000-000000000401";
    const requestedStatuses: string[] = [];
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/smart-lists", () => HttpResponse.json([{
        id: smartListId,
        name: "全部状态",
        color: "#6C5CE7",
        sort_order: 1024,
        source_list_ids: ["00000000-0000-4000-8000-000000000010"],
        source_group_ids: [],
        filters: { statuses: ["active", "completed"], priorities: [], tag_ids: [], date: null },
        task_count: 2,
        created_at: "2026-06-11T08:00:00Z",
        updated_at: "2026-06-11T08:00:00Z",
      }])),
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("smart_list_id") !== smartListId) return;
        const status = url.searchParams.get("status") || "";
        const activeOnly = url.searchParams.get("active_only") === "true";
        requestedStatuses.push(activeOnly ? "active" : status);
        const item = status === "2"
          ? makeTask({ id: "smart-completed", title: "智能已完成", status: 2,
            completed_at: "2026-06-11T08:00:00Z" })
          : makeTask({ id: "smart-active", title: "智能未完成", status: 1 });
        return HttpResponse.json({ items: [item], next_cursor: null });
      }),
    );
    const { container } = renderApp(`/smart-list/${smartListId}`);

    const activeTitle = await screen.findByText("智能未完成");
    const completedTitle = await screen.findByText("智能已完成");
    expect(screen.getByRole("button", { name: "收起已完成区段" })).toBeInTheDocument();
    expect(activeTitle.compareDocumentPosition(completedTitle)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".task-section")?.textContent).toContain("智能已完成");
    expect(requestedStatuses).toEqual(expect.arrayContaining(["active", "2"]));
    expect(requestedStatuses).not.toContain("0");
  });

  it("includes group sources when picking a list for a smart-list quick add", async () => {
    const user = userEvent.setup();
    const smartListId = "00000000-0000-4000-8000-000000000402";
    const groupId = "00000000-0000-4000-8000-000000000030";
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/list-groups", () => HttpResponse.json([{
        id: groupId,
        name: "工作分组",
        sort_order: 1024,
        is_collapsed: false,
        created_at: "2026-06-11T08:00:00Z",
        updated_at: "2026-06-11T08:00:00Z",
      }])),
      http.get("http://127.0.0.1:8000/api/v1/lists", () => HttpResponse.json([
        inbox,
        { ...workList, group_id: groupId },
      ])),
      http.get("http://127.0.0.1:8000/api/v1/smart-lists", () => HttpResponse.json([{
        id: smartListId,
        name: "分组与清单来源",
        color: "#6C5CE7",
        sort_order: 1024,
        source_list_ids: [inbox.id],
        source_group_ids: [groupId],
        filters: { statuses: ["active"], priorities: [], tag_ids: [], date: null },
        task_count: 0,
        created_at: "2026-06-11T08:00:00Z",
        updated_at: "2026-06-11T08:00:00Z",
      }])),
    );

    renderApp(`/smart-list/${smartListId}`);

    const trigger = await screen.findByRole("button", { name: "选择任务所属清单" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await user.click(trigger);

    const menu = await screen.findByRole("menu", { name: "选择任务所属清单" });
    // 单清单来源（收集箱）与分组来源（工作分组下的工作清单）合并展示。
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent))
      .toEqual(["收集箱", "工作"]);
  });

  it("shows overdue tasks below today's tasks in the today view", async () => {
    const user = userEvent.setup();
    const today = new Date();
    today.setHours(10, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const section = new URL(request.url).searchParams.get("date_section");
        const task = section === "overdue"
          ? makeTask({ id: "00000000-0000-4000-8000-000000000302", title: "昨天截止", due_at: yesterday.toISOString() })
          : makeTask({ id: "00000000-0000-4000-8000-000000000301", title: "今天截止", due_at: today.toISOString() });
        return HttpResponse.json({ items: [task], next_cursor: null });
      }),
    );
    const { container } = renderApp("/view/today");

    const todayTitle = await screen.findByText("今天截止");
    const overdueTitle = await screen.findByText("昨天截止");
    expect(screen.getByText("已过期")).toBeInTheDocument();
    expect(screen.getByText("2 个任务")).toBeInTheDocument();
    expect(
      todayTitle.compareDocumentPosition(overdueTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelector(".task-section")?.textContent).toContain("昨天截止");

    const overdueSection = screen.getByRole("button", { name: "收起已过期区段" });
    await user.click(overdueSection);
    expect(overdueSection).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("昨天截止")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("todo-collapsed-task-sections") || "{}"))
      .toEqual({ "view:today:overdue": "true" });

    overdueSection.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("昨天截止")).toBeInTheDocument();
  });

  it("renders list actions outside the scrollable list container", async () => {
    const user = userEvent.setup();
    const { container } = renderApp();

    await user.click(await screen.findByRole("button", { name: "管理清单 工作" }));

    const menu = screen.getByRole("menu", { name: "管理清单 工作" });
    expect(menu).toBeInTheDocument();
    expect(container.querySelector(".custom-lists")).not.toContainElement(menu);
    expect(container).not.toContainElement(menu);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "管理清单 工作" })).not.toBeInTheDocument();
  });

  it("opens task actions from the more button and removes detail footer actions", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    expect(await screen.findByText("任务详情")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "完成" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "删除" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "更多操作 编写测试" }));
    await user.click(screen.getByRole("menuitem", { name: "删除" }));

    expect(screen.getByRole("alertdialog", { name: "删除任务" })).toBeInTheDocument();
  });

  it("opens the task action menu on right click", async () => {
    const user = userEvent.setup();
    renderApp();

    const title = await screen.findByText("编写测试");
    const row = title.closest(".task-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row!);

    await user.click(await screen.findByRole("menuitem", { name: "删除" }));
    expect(screen.getByRole("alertdialog", { name: "删除任务" })).toBeInTheDocument();
  });

  it("opens a styled dialog for renaming a list", async () => {
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole("button", { name: "管理清单 工作" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名" }));

    expect(screen.getByRole("dialog", { name: "重命名清单" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("工作");
  });

  it("completes a task from the task row", async () => {
    const user = userEvent.setup();
    renderApp("/list/00000000-0000-4000-8000-000000000011");

    const checkbox = await screen.findByRole("checkbox", { name: "完成任务" });
    expect(checkbox).toHaveClass("task-checkbox", "has-priority", "priority-3");
    await user.click(checkbox);

    const reopenCheckboxes = await screen.findAllByRole("checkbox", { name: "重新打开任务" });
    expect(reopenCheckboxes.some((item) => item.getAttribute("aria-checked") === "true")).toBe(
      true,
    );
    expect(screen.getAllByText("工作清单任务").length).toBeGreaterThan(0);
  });

  it("uses the pointer cursor while hovering task checkboxes", async () => {
    renderApp();

    const title = await screen.findByText("编写测试");
    const row = title.closest<HTMLElement>(".task-row");
    const checkbox = await screen.findByRole("checkbox", { name: "完成任务" });

    expect(row).not.toBeNull();
    expect(row).toHaveStyle({ cursor: "default" });
    expect(checkbox).toHaveStyle({ cursor: "pointer" });

    fireEvent.pointerEnter(checkbox);
    expect(row).toHaveStyle({ cursor: "pointer" });

    fireEvent.pointerLeave(checkbox);
    expect(row).toHaveStyle({ cursor: "default" });

    fireEvent.mouseEnter(checkbox);
    expect(row).toHaveStyle({ cursor: "pointer" });

    fireEvent.mouseLeave(checkbox);
    expect(row).toHaveStyle({ cursor: "default" });
  });

  it("defines hover affordance for task checkboxes", () => {
    const desktopCss = readFileSync(`${process.cwd()}/src/styles/desktop.css`, "utf8");

    expect(desktopCss).toContain(".task-checkbox:hover");
    expect(desktopCss).toContain("border-color: var(--checkbox-accent)");
    expect(desktopCss).toContain("background: var(--checkbox-hover-background)");
    expect(desktopCss).toContain("box-shadow: 0 0 0 3px var(--checkbox-hover-ring)");
    expect(desktopCss).toContain('.task-checkbox[data-state="checked"]:hover');
  });

  it("keeps a completed task visible briefly before removing it from active views", async () => {
    const user = userEvent.setup();
    renderApp("/view/all");

    const checkbox = await screen.findByRole("checkbox", { name: "完成任务" });
    await user.click(checkbox);

    expect(await screen.findByRole("checkbox", { name: "重新打开任务" })).toBeChecked();
    expect(screen.getByText("编写测试")).toBeInTheDocument();

    await waitFor(() => expect(screen.queryByText("编写测试")).not.toBeInTheDocument());
  });

  it("updates the task checkbox color immediately when priority changes", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const checkbox = await screen.findByRole("checkbox", { name: "完成任务" });
    expect(checkbox).toHaveClass("priority-3");

    await user.click(screen.getByRole("combobox", { name: "优先级" }));
    await user.click(screen.getByRole("option", { name: "高" }));

    expect(checkbox).toHaveClass("priority-5");
    expect(checkbox).not.toHaveClass("priority-3");
  });

  it("changes task status via PATCH and keeps the task in the active list", async () => {
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = (await request.json()) as Record<string, unknown>;
          patches.push(patch);
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await screen.findByText("编写测试", { selector: ".task-title" });
    const activeRow = () =>
      screen.getByText("编写测试", { selector: ".task-title" }).closest(".task-row");
    expect(activeRow()).toHaveTextContent("未开始");

    const statusSelect = await screen.findByRole("combobox", { name: "状态" });
    await user.click(statusSelect);
    await user.click(screen.getByRole("option", { name: "进行中" }));

    await waitFor(() => expect(patches).toContainEqual({ status: 1 }), { timeout: 1500 });
    expect(activeRow()).not.toBeNull();
    expect(activeRow()).toHaveTextContent("进行中");
    expect(screen.getByText("编写测试", { selector: ".task-title" })).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "状态" }));
    await user.click(screen.getByRole("option", { name: "待审查" }));

    await waitFor(() => expect(patches).toContainEqual({ status: 3 }), { timeout: 1500 });
    expect(activeRow()).toHaveTextContent("待审查");
    expect(screen.getByText("编写测试", { selector: ".task-title" })).toBeInTheDocument();
    expect(patches.some((patch) => patch.status === 2)).toBe(false);
  });

  it("reopens a completed task from the detail panel", async () => {
    let completed = true;
    const completedTask = () =>
      makeTask({
        id: "00000000-0000-4000-8000-000000000103",
        title: "收集箱已完成",
        status: completed ? 2 : 0,
        completed_at: completed ? "2026-06-11T08:00:00Z" : null,
        tags: [],
      });
    server.use(
      http.get(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        () => HttpResponse.json(completedTask()),
      ),
      http.post(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId/reopen",
        () => {
          completed = false;
          return HttpResponse.json(completedTask());
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/completed?task=00000000-0000-4000-8000-000000000103");

    await user.click(await screen.findByRole("button", { name: "重新打开" }));

    expect(await screen.findByRole("combobox", { name: "状态" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新打开" })).not.toBeInTheDocument();
    expect(completed).toBe(false);
  });

  it("shows relative due dates and keeps the date visible while editing", async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const later = new Date(today);
    later.setDate(later.getDate() + 3);
    const tasks = [
      makeTask({ due_at: today.toISOString(), is_all_day: true }),
      makeTask({
        id: "00000000-0000-4000-8000-000000000101",
        title: "明日任务",
        due_at: tomorrow.toISOString(),
        is_all_day: true,
      }),
      makeTask({
        id: "00000000-0000-4000-8000-000000000102",
        title: "后续任务",
        due_at: later.toISOString(),
        is_all_day: true,
      }),
    ];
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const status = new URL(request.url).searchParams.get("status");
        if (status === "2") {
          return HttpResponse.json({ items: [], next_cursor: null });
        }
        return HttpResponse.json({ items: tasks, next_cursor: null });
      }),
      http.get(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        ({ params }) =>
          HttpResponse.json(tasks.find((task) => task.id === params.taskId)),
      ),
    );
    const user = userEvent.setup();
    renderApp();

    const todayTitle = await screen.findByText("编写测试");
    const todayRow = todayTitle.closest(".task-row");
    const tomorrowRow = screen.getByText("明日任务").closest(".task-row");
    const laterRow = screen.getByText("后续任务").closest(".task-row");
    expect(todayRow?.querySelector(".task-date")).toHaveTextContent("今天");
    expect(tomorrowRow?.querySelector(".task-date")).toHaveTextContent("明天");
    expect(laterRow?.querySelector(".task-date")).toHaveTextContent(
      new Intl.DateTimeFormat("zh-CN", {
        month: "numeric",
        day: "numeric",
      }).format(later),
    );

    await user.click(todayTitle);

    expect(screen.getByRole("textbox", { name: "编辑任务标题" })).toHaveFocus();
    expect(todayRow?.querySelector(".task-date")).toHaveTextContent("今天");
  });

  it("sets task priority with Alt plus a number while the task title is focused", async () => {
    const patches: object[] = [];
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = (await request.json()) as object;
          patches.push(patch);
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByText("编写测试"));
    const title = screen.getByRole("textbox", { name: "编辑任务标题" });
    expect(title).toHaveFocus();

    for (const [key, priority] of [["3", 5], ["2", 3], ["1", 1], ["0", 0]] as const) {
      const shortcut = new KeyboardEvent("keydown", {
        key,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      expect(title.dispatchEvent(shortcut)).toBe(false);
      await waitFor(() => expect(patches.at(-1)).toEqual({ priority }));
    }
  });

  it("sets and clears task due dates with Ctrl plus a number", async () => {
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = (await request.json()) as Record<string, unknown>;
          patches.push(patch);
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const detailTitle = await screen.findByRole("button", { name: "编辑任务标题" });
    const expectedDates = ["1", "2", "3"].map((key) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      if (key === "2") date.setDate(date.getDate() + 1);
      if (key === "3") {
        const daysUntilNextMonday = ((8 - date.getDay()) % 7) || 7;
        date.setDate(date.getDate() + daysUntilNextMonday);
      }
      return date.toISOString();
    });

    for (const [index, key] of ["1", "2", "3"].entries()) {
      const shortcut = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      expect(detailTitle.dispatchEvent(shortcut)).toBe(false);
      await waitFor(() =>
        expect(patches.at(-1)).toEqual({
          due_at: expectedDates[index],
          is_all_day: true,
          reminder_at: null,
        }),
      );
    }

    const clearShortcut = new KeyboardEvent("keydown", {
      key: "0",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(detailTitle.dispatchEvent(clearShortcut)).toBe(false);
    await waitFor(() =>
      expect(patches.at(-1)).toEqual({ due_at: null, reminder_at: null }),
    );
  });

  it("debounces search before requesting filtered tasks", async () => {
    const requestedQueries: string[] = [];
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        requestedQueries.push(new URL(request.url).searchParams.get("query") || "");
        return HttpResponse.json({ items: [makeTask()], next_cursor: null });
      }),
    );
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole("button", { name: "展开搜索" }));
    await user.type(await screen.findByRole("textbox", { name: "搜索任务" }), "测试");
    await waitFor(() => expect(requestedQueries).toContain("测试"), { timeout: 1200 });
    expect(requestedQueries.filter((query) => query === "测试")).toHaveLength(2);
  });

  it("does not intercept application shortcuts while editing text", async () => {
    const user = userEvent.setup();
    renderApp();

    const input = await screen.findByRole("textbox", { name: "快速添加任务" });
    await user.click(input);

    const newTaskShortcut = new KeyboardEvent("keydown", {
      key: "n",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    const searchShortcut = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    expect(input.dispatchEvent(newTaskShortcut)).toBe(true);
    expect(input.dispatchEvent(searchShortcut)).toBe(true);
    expect(input).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "搜索任务" })).not.toBeInTheDocument();
  });

  it("does not close task details while an IME composition is active", async () => {
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const title = await screen.findByRole("button", { name: "编辑任务标题" });
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(escape, "isComposing", { value: true });

    expect(title.dispatchEvent(escape)).toBe(true);
    expect(screen.getByText("任务详情")).toBeInTheDocument();
  });

  it("opens the sort menu and updates the active sort", async () => {
    const user = userEvent.setup();
    renderApp();

    const trigger = await screen.findByRole("button", { name: "选择排序方式" });
    expect(trigger).toHaveTextContent("手动");

    await user.click(trigger);
    await user.click(screen.getByRole("menuitemradio", { name: "优先级" }));

    expect(trigger).toHaveTextContent("优先级");
    expect(screen.queryByRole("menu", { name: "任务排序" })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("todo-task-sorts") || "{}")).toMatchObject({
      "view:inbox": "priority_desc",
    });
  });

  it("restores workspace route, sort, and selected task from saved preferences", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "todo-last-workspace-route",
      "/list/00000000-0000-4000-8000-000000000011?task=00000000-0000-4000-8000-000000000201",
    );
    localStorage.setItem(
      "todo-task-sorts",
      JSON.stringify({ "list:00000000-0000-4000-8000-000000000011": "priority_desc" }),
    );
    localStorage.setItem(
      "todo-selected-tasks",
      JSON.stringify({ "view:inbox": "00000000-0000-4000-8000-000000000100" }),
    );

    renderApp("/");

    expect(await screen.findByRole("heading", { name: "工作" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "选择排序方式" })).toHaveTextContent(
      "优先级",
    );
    expect(screen.getAllByText("工作清单任务").length).toBeGreaterThan(0);
  });

  it("shows completed tasks in inbox below active tasks", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox");

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(await screen.findByText("编写测试")).toBeInTheDocument();
    expect(document.querySelector(".task-section-label")).toHaveTextContent("已完成");
    expect(screen.getByText("收集箱已完成")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起已完成区段" }));
    expect(screen.queryByText("收集箱已完成")).not.toBeInTheDocument();
  });

  it("shows completed tasks in a separate section when a list is selected", async () => {
    const user = userEvent.setup();
    renderApp();

    expect((await screen.findAllByText("编写测试")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /^工作/ }));

    expect(await screen.findByRole("heading", { name: "工作" })).toBeInTheDocument();
    expect(screen.getAllByText("工作清单任务").length).toBeGreaterThan(0);
    expect(document.querySelector(".task-section-label")).toHaveTextContent("已完成");
    expect(screen.getByText("已完成工作")).toBeInTheDocument();
  });

  it("restores the selected task when returning to a previous scope", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    expect((await screen.findAllByText("编写测试")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "今天" }));
    await screen.findByRole("heading", { name: "今天" });

    await user.click(screen.getByRole("button", { name: "收集箱" }));
    expect((await screen.findAllByText("编写测试")).length).toBeGreaterThan(0);
    expect(JSON.parse(localStorage.getItem("todo-selected-tasks") || "{}")).toMatchObject({
      "view:inbox": "00000000-0000-4000-8000-000000000100",
    });
  });

  it("auto-collapses the sidebar at medium widths without changing the saved preference", async () => {
    setWindowWidth(1200);
    const user = userEvent.setup();
    const { container } = renderApp();

    await screen.findByRole("heading", { name: "收集箱" });
    const shell = container.querySelector(".app-shell");
    expect(shell).toHaveClass("compact-sidebar", "sidebar-collapsed");
    const collapsedList = screen.getByRole("button", { name: "工作，0 个任务" });
    expect(collapsedList).toHaveTextContent("工");

    await user.hover(collapsedList);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("工作0 个任务");

    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(shell).toHaveClass("sidebar-overlay-open");
    expect(localStorage.getItem("todo-sidebar-collapsed")).toBeNull();

    await user.click(screen.getByRole("button", { name: "今天" }));
    expect(await screen.findByRole("heading", { name: "今天" })).toBeInTheDocument();
    expect(shell).not.toHaveClass("sidebar-overlay-open");
  });

  it("uses a dismissible detail drawer at narrow widths", async () => {
    setWindowWidth(1000);
    const user = userEvent.setup();
    const { container } = renderApp(
      "/view/inbox?task=00000000-0000-4000-8000-000000000100",
    );

    expect(await screen.findByText("任务详情")).toBeInTheDocument();
    expect(container.querySelector(".app-shell")).toHaveClass("detail-drawer");

    await user.click(screen.getByRole("button", { name: "关闭详情抽屉" }));

    expect(screen.queryByText("任务详情")).not.toBeInTheDocument();
  });

  it("autosaves the title after 500ms", async () => {
    const patches: unknown[] = [];
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = await request.json();
          patches.push(patch);
          return HttpResponse.json(makeTask({ ...(patch as object) }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const title = await openDetailTitleEditor(user);
    await user.clear(title);
    await user.type(title, "自动保存");

    await waitFor(
      () => expect(patches).toContainEqual({ title: "自动保存" }),
      { timeout: 1500 },
    );
    expect(screen.getByText("已保存")).toBeInTheDocument();
  });

  it("keeps newer detail edits when an older autosave response returns", async () => {
    let resolveFirstSave: (() => void) | undefined;
    const patches: unknown[] = [];
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = (await request.json()) as object;
          patches.push(patch);
          if (patches.length === 1) {
            await new Promise<void>((resolve) => {
              resolveFirstSave = resolve;
            });
          }
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const description = await screen.findByRole("textbox", { name: "任务描述" });
    await user.type(description, "第一段");
    await waitFor(() => expect(patches).toContainEqual({ description: "第一段" }));

    await user.type(description, "继续输入");
    expect(description).toHaveValue("第一段继续输入");

    act(() => resolveFirstSave?.());

    await waitFor(() => expect(description).toHaveValue("第一段继续输入"));
  });

  it("does not refetch stale task detail after autosave", async () => {
    let detailRequests = 0;
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks/:taskId", () => {
        detailRequests += 1;
        return HttpResponse.json(makeTask({ description: "" }));
      }),
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          const patch = (await request.json()) as object;
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const description = await screen.findByRole("textbox", { name: "任务描述" });
    await user.type(description, "保存后的内容");

    expect(await screen.findByText("已保存")).toBeInTheDocument();
    expect(description).toHaveValue("保存后的内容");
    expect(detailRequests).toBe(1);
  });

  it("keeps edits after an autosave failure and retries", async () => {
    let attempts = 0;
    server.use(
      http.patch(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        async ({ request }) => {
          attempts += 1;
          const patch = (await request.json()) as object;
          if (attempts === 1) {
            return HttpResponse.json(
              { error: { code: "SAVE_FAILED", message: "保存失败", fields: null } },
              { status: 500 },
            );
          }
          return HttpResponse.json(makeTask({ ...patch }));
        },
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    const title = await openDetailTitleEditor(user);
    await user.clear(title);
    await user.type(title, "保留的编辑");
    expect(await screen.findByText("保存失败", {}, { timeout: 1500 })).toBeInTheDocument();
    expect(title).toHaveValue("保留的编辑");

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("已保存")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("closes the date picker with Escape without closing task details", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await user.click(await screen.findByRole("button", { name: "截止日期" }));
    expect(screen.getByRole("dialog", { name: "截止日期选择器" })).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "截止日期选择器" })).not.toBeInTheDocument();
    expect(screen.getByText("任务详情")).toBeInTheDocument();
  });

  it("closes the date picker when clicking outside it", async () => {
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await user.click(await screen.findByRole("button", { name: "截止日期" }));
    expect(screen.getByRole("dialog", { name: "截止日期选择器" })).toBeInTheDocument();

    await user.click(screen.getByText("任务详情"));

    expect(screen.queryByRole("dialog", { name: "截止日期选择器" })).not.toBeInTheDocument();
    expect(screen.getByText("任务详情")).toBeInTheDocument();
  });

  it("closes both pickers when clicking their already-selected date", async () => {
    server.use(
      http.get(
        "http://127.0.0.1:8000/api/v1/tasks/:taskId",
        () =>
          HttpResponse.json(
            makeTask({
              due_at: "2026-06-12T09:30:00Z",
              reminder_at: "2026-06-12T08:30:00Z",
            }),
          ),
      ),
    );
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await user.click(await screen.findByRole("button", { name: "截止日期" }));
    expect(screen.getByRole("dialog", { name: "截止日期选择器" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "2026年6月12日" }));

    expect(screen.queryByRole("dialog", { name: "截止日期选择器" })).not.toBeInTheDocument();
    expect(screen.getByText("任务详情")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "提醒时间" }));
    expect(screen.getByRole("dialog", { name: "提醒时间选择器" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "2026年6月12日" }));

    expect(screen.queryByRole("dialog", { name: "提醒时间选择器" })).not.toBeInTheDocument();
    expect(screen.getByText("任务详情")).toBeInTheDocument();
  });

  it("opens the settings page and saves the backend api url", async () => {
    server.use(
      http.get("http://127.0.0.1:9000/health", () =>
        HttpResponse.json({ status: "ok", database: "ok" }),
      ),
      http.get("http://127.0.0.1:9000/api/v1/lists", () => HttpResponse.json([])),
      http.get("http://127.0.0.1:9000/api/v1/lists/trash", () => HttpResponse.json([])),
      http.get("http://127.0.0.1:9000/api/v1/lists/archived", () => HttpResponse.json([])),
      http.get("http://127.0.0.1:9000/api/v1/list-groups", () => HttpResponse.json([])),
      http.get("http://127.0.0.1:9000/api/v1/tags", () => HttpResponse.json([])),
      http.get("http://127.0.0.1:9000/api/v1/tasks", () =>
        HttpResponse.json({ items: [], next_cursor: null }),
      ),
    );
    const user = userEvent.setup();
    renderApp("/settings");

    expect(await screen.findByRole("heading", { name: "设置" })).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "后端接口地址" });
    await user.clear(input);
    await user.type(input, "http://127.0.0.1:9000");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(localStorage.getItem("ai-api-base-url")).toBe("http://127.0.0.1:9000");
    expect(await screen.findByRole("heading", { name: "登录 AI 清单" })).toBeInTheDocument();
    expect(localStorage.getItem("todolist-access-token")).toBeNull();
    expect(localStorage.getItem("todolist-refresh-token")).toBeNull();
  });

  it("renders mobile bottom nav with three items at narrow width", async () => {
    setWindowWidth(390);
    renderApp();

    const nav = await screen.findByRole("navigation");
    const items = nav.querySelectorAll(".mobile-nav-item");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("收集箱");
    expect(items[1]).toHaveTextContent("今天");
    expect(items[2]).toHaveTextContent("全部");
    expect(screen.queryByRole("textbox", { name: "快速添加任务" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建任务" })).toBeInTheDocument();
  });

  it("creates a mobile task from the bottom composer with task properties", async () => {
    setWindowWidth(390);
    const createdBodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post(
        "http://127.0.0.1:8000/api/v1/tasks",
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          createdBodies.push(body);
          return HttpResponse.json(
            makeTask({
              id: "00000000-0000-4000-8000-000000000999",
              ...body,
              tags: [],
            }),
            { status: 201 },
          );
        },
      ),
    );
    const user = userEvent.setup();
    renderApp();

    await screen.findByText("编写测试");
    await user.click(screen.getByRole("button", { name: "新建任务" }));

    expect(screen.getByRole("dialog", { name: "新建任务" })).toBeInTheDocument();
    const title = screen.getByRole("textbox", { name: "新任务标题" });
    await waitFor(() => expect(title).toHaveFocus());
    await user.type(title, "移动端新增任务");

    const today = new Date();
    const dueAt = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    ).toISOString();
    await user.click(screen.getByRole("button", { name: "日期" }));
    expect(title).toHaveFocus();
    await user.click(
      screen.getByRole("button", {
        name: `${today.getFullYear()}年${today.getMonth() + 1}月${today.getDate()}日`,
      }),
    );
    expect(title).toHaveFocus();
    await user.click(screen.getByRole("combobox", { name: "优先级" }));
    expect(title).toHaveFocus();
    await user.click(screen.getByRole("option", { name: "高" }));
    expect(title).toHaveFocus();
    await user.click(screen.getByRole("combobox", { name: "清单" }));
    expect(title).toHaveFocus();
    await user.click(screen.getByRole("option", { name: "工作" }));
    expect(title).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "创建任务" }));

    await waitFor(() =>
      expect(createdBodies).toContainEqual({
        title: "移动端新增任务",
        priority: 5,
        list_id: "00000000-0000-4000-8000-000000000011",
        due_at: dueAt,
        is_all_day: true,
      }),
    );
    expect(screen.queryByRole("dialog", { name: "新建任务" })).not.toBeInTheDocument();
  });

  it("adds a mobile task to the current list without opening details", async () => {
    setWindowWidth(390);
    const user = userEvent.setup();
    renderApp();

    await screen.findByText("编写测试");
    await user.click(screen.getByRole("button", { name: "新建任务" }));
    await user.type(screen.getByRole("textbox", { name: "新任务标题" }), "移动端列表任务");
    await user.click(screen.getByRole("button", { name: "创建任务" }));

    expect(await screen.findByText("移动端列表任务")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建任务" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("任务详情")).not.toBeInTheDocument();
  });

  it("opens the more drawer from the top-left trigger on mobile", async () => {
    setWindowWidth(390);
    const user = userEvent.setup();
    renderApp();

    await screen.findByText("编写测试");
    await user.click(screen.getByRole("button", { name: "打开更多" }));

    expect(await screen.findByRole("button", { name: "已完成" })).toBeInTheDocument();
    expect(screen.getByText("回收站")).toBeInTheDocument();
    expect(screen.getByText("个人中心")).toBeInTheDocument();
    expect(screen.getByText("设置")).toBeInTheDocument();
    expect(screen.getByText("工作")).toBeInTheDocument();
  });

  it("pulls to refresh the current task list on mobile", async () => {
    setWindowWidth(390);
    let showRemoteUpdate = false;
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("view") === "inbox") {
          return HttpResponse.json({
            items: [
              makeTask({
                title: showRemoteUpdate ? "移动端远端任务" : "编写测试",
              }),
            ],
            next_cursor: null,
          });
        }
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    const { container } = renderApp();

    expect(await screen.findByText("编写测试")).toBeInTheDocument();
    showRemoteUpdate = true;

    const refreshArea = container.querySelector(".mobile-refresh-area");
    expect(refreshArea).not.toBeNull();
    fireEvent.touchStart(refreshArea!, { touches: [{ clientX: 20, clientY: 0 }] });
    fireEvent.touchMove(refreshArea!, { touches: [{ clientX: 22, clientY: 140 }] });
    fireEvent.touchEnd(refreshArea!, { changedTouches: [{ clientX: 22, clientY: 140 }] });

    expect(await screen.findByText("移动端远端任务")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("编写测试")).not.toBeInTheDocument());
  });

  it("does not pull to refresh mobile tasks while the list is scrolled", async () => {
    setWindowWidth(390);
    let inboxRequests = 0;
    let showRemoteUpdate = false;
    server.use(
      http.get("http://127.0.0.1:8000/api/v1/tasks", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("view") === "inbox") {
          inboxRequests += 1;
          return HttpResponse.json({
            items: [
              makeTask({
                title: showRemoteUpdate ? "不应显示的远端任务" : "编写测试",
              }),
            ],
            next_cursor: null,
          });
        }
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    const { container } = renderApp();

    expect(await screen.findByText("编写测试")).toBeInTheDocument();
    const initialRequests = inboxRequests;
    showRemoteUpdate = true;

    const taskList = container.querySelector<HTMLElement>(".task-list");
    const refreshArea = container.querySelector(".mobile-refresh-area");
    expect(taskList).not.toBeNull();
    expect(refreshArea).not.toBeNull();
    taskList!.scrollTop = 40;
    fireEvent.touchStart(refreshArea!, { touches: [{ clientX: 20, clientY: 0 }] });
    fireEvent.touchMove(refreshArea!, { touches: [{ clientX: 22, clientY: 140 }] });
    fireEvent.touchEnd(refreshArea!, { changedTouches: [{ clientX: 22, clientY: 140 }] });

    await act(async () => {});
    expect(inboxRequests).toBe(initialRequests);
    expect(screen.queryByText("不应显示的远端任务")).not.toBeInTheDocument();
  });

  it("opens task detail full-screen on mobile", async () => {
    setWindowWidth(390);
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    expect(await screen.findByText("任务详情")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
  });

  it("closes mobile detail via back button", async () => {
    setWindowWidth(390);
    const user = userEvent.setup();
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await screen.findByText("任务详情");
    await user.click(screen.getByRole("button", { name: "返回" }));

    expect(screen.queryByText("任务详情")).not.toBeInTheDocument();
    expect(await screen.findByText("编写测试")).toBeInTheDocument();
  });

  it("hides the TaskDetail toolbar on mobile to avoid duplicate header", async () => {
    setWindowWidth(390);
    renderApp("/view/inbox?task=00000000-0000-4000-8000-000000000100");

    await screen.findByText("任务详情");
    const toolbars = document.querySelectorAll(".detail-toolbar");
    for (const toolbar of toolbars) {
      expect(toolbar).not.toBeVisible();
    }
  });

  it("still uses mobile layout at 899px", async () => {
    setWindowWidth(899);
    renderApp();

    expect(await screen.findByRole("navigation")).toBeInTheDocument();
    expect(document.querySelector(".mobile-shell")).toBeInTheDocument();
  });

  it("switches to desktop layout at 900px", async () => {
    setWindowWidth(900);
    renderApp();

    expect(await screen.findByRole("heading", { name: "收集箱" })).toBeInTheDocument();
    expect(document.querySelector(".app-shell")).toBeInTheDocument();
    expect(document.querySelector(".mobile-shell")).not.toBeInTheDocument();
  });

  it("keeps the settings page available when the backend health check fails", async () => {
    server.use(
      http.get("http://127.0.0.1:8000/health", () => HttpResponse.json({}, { status: 500 })),
    );

    renderApp("/settings");

    expect(await screen.findByRole("heading", { name: "设置" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "无法连接到服务" })).not.toBeInTheDocument();
  });

  it("shows the connection error page and retries", async () => {
    const health = vi.fn();
    server.use(
      http.get("http://127.0.0.1:8000/health", () => {
        health();
        return HttpResponse.error();
      }),
    );
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByRole("heading", { name: "无法连接到服务" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /重试连接/ }));
    await act(async () => {});
    expect(health).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "打开设置" }));
    expect(await screen.findByRole("heading", { name: "设置" })).toBeInTheDocument();
  });
});

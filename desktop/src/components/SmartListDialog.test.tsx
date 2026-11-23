import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SmartListDialog } from "./SmartListDialog";
import type { ListGroup, SmartList, TaskList } from "@/types";

const timestamp = "2026-08-31T00:00:00Z";

function makeGroup(id: string, name: string, sortOrder: number): ListGroup {
  return { id, name, sort_order: sortOrder, is_collapsed: false,
    created_at: timestamp, updated_at: timestamp };
}

function makeList(
  id: string,
  name: string,
  sortOrder: number,
  groupId: string | null,
): TaskList {
  return {
    id, name, sort_order: sortOrder, group_id: groupId, color: "#6C5CE7",
    system_type: null, task_count: 0, archived_at: null, deleted_at: null,
    deletion_batch_id: null, created_at: timestamp, updated_at: timestamp,
  };
}

const groups = [makeGroup("g2", "生活", 2048), makeGroup("g1", "工作", 1024)];
const lists = [
  makeList("l2", "工作二", 2048, "g1"),
  makeList("l3", "生活一", 1024, "g2"),
  makeList("l1", "工作一", 1024, "g1"),
  makeList("l4", "收集箱", 512, null),
];

function makeSmartList(overrides: Partial<SmartList> = {}): SmartList {
  return {
    id: "s1", name: "已有智能清单", color: "#6C5CE7", sort_order: 1024,
    source_list_ids: [], source_group_ids: [],
    filters: { statuses: ["active"], priorities: [], tag_ids: [], date: null },
    task_count: 0, created_at: timestamp, updated_at: timestamp,
    ...overrides,
  };
}

function renderDialog(options: { smartList?: SmartList; onSubmit?: ReturnType<typeof vi.fn> } = {}) {
  const onSubmit = options.onSubmit || vi.fn().mockResolvedValue(undefined);
  render(<SmartListDialog smartList={options.smartList} lists={lists} groups={groups} tags={[]}
    onClose={vi.fn()} onSubmit={onSubmit} />);
  return onSubmit;
}

describe("SmartListDialog 来源清单与分组", () => {
  it("按分组与清单顺序展示，未分组清单放在末尾且没有整组来源", () => {
    renderDialog();
    const labels = screen.getAllByText(/^(工作|生活|未分组)$/);
    expect(labels.map((item) => item.textContent)).toEqual(["工作", "生活", "未分组"]);
    const workGroup = labels[0].closest(".smart-source-group") as HTMLElement;
    expect(within(workGroup).getAllByRole("checkbox").map((item) => item.getAttribute("aria-label")))
      .toEqual(["选择分组 工作", "选择清单 工作一", "选择清单 工作二"]);
    // 「未分组」没有真实分组实体，不能作为整组来源。
    expect(screen.queryByRole("checkbox", { name: "选择分组 未分组" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择清单 收集箱" })).toBeInTheDocument();
  });

  it("勾选分组只提交 source_group_ids，不展开为组内清单来源", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText("名称"), "整组任务");

    const groupCheckbox = screen.getByRole("checkbox", { name: "选择分组 工作" });
    await user.click(groupCheckbox);

    expect(groupCheckbox).toBeChecked();
    expect(screen.getByText("整组")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择清单 工作一" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择清单 工作二" })).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "创建" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      name: "整组任务",
      source_group_ids: ["g1"],
      source_list_ids: [],
    }));
  });

  it("分组来源与组内清单来源互相独立并可并存", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText("名称"), "并存来源");

    await user.click(screen.getByRole("checkbox", { name: "选择分组 工作" }));
    await user.click(screen.getByRole("checkbox", { name: "选择清单 工作一" }));

    // 整组来源不改变清单行的勾选状态，二者独立。
    expect(screen.getByRole("checkbox", { name: "选择分组 工作" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择清单 工作一" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择清单 工作二" })).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "创建" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      source_group_ids: ["g1"],
      source_list_ids: ["l1"],
    }));
  });

  it("取消分组来源不会清空已单独勾选的清单", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText("名称"), "取消整组");

    const groupCheckbox = screen.getByRole("checkbox", { name: "选择分组 工作" });
    await user.click(groupCheckbox);
    await user.click(screen.getByRole("checkbox", { name: "选择清单 工作一" }));
    await user.click(groupCheckbox);

    expect(groupCheckbox).not.toBeChecked();
    expect(screen.queryByText("整组")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择清单 工作一" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "创建" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      source_group_ids: [],
      source_list_ids: ["l1"],
    }));
  });

  it("折叠分组时保留两类来源并提交", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText("名称"), "折叠分组");

    await user.click(screen.getByRole("checkbox", { name: "选择分组 生活" }));
    await user.click(screen.getByRole("button", { name: "折叠分组 生活" }));

    expect(screen.queryByRole("checkbox", { name: "选择清单 生活一" })).not.toBeInTheDocument();
    expect(screen.getByText("整组")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "创建" }));

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      source_group_ids: ["g2"],
      source_list_ids: [],
    }));
  });

  it("编辑含两类来源的智能清单时回填并原样提交", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog({ smartList: makeSmartList({
      name: "既有智能清单",
      source_list_ids: ["l2", "l4"],
      source_group_ids: ["g2"],
    }) });

    expect(screen.getByRole("checkbox", { name: "选择分组 生活" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择分组 工作" })).not.toBeChecked();
    expect(screen.getAllByText("整组")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "选择清单 工作二" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择清单 生活一" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "选择清单 收集箱" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      name: "既有智能清单",
      source_group_ids: ["g2"],
      source_list_ids: ["l2", "l4"],
    }));
  });

  it("没有来源时提示并禁止提交", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText("名称"), "没有来源");

    expect(screen.getByText("请至少选择一个来源清单或分组")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "创建" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

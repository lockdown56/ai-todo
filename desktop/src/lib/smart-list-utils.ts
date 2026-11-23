import type { SmartList, TaskList } from "@/types";

/**
 * 智能清单当前可用的来源清单 = 单清单来源 ∪ 动态分组来源下的清单。
 * 分组来源包含该组当前与未来新增的清单，服务端负责按来源过滤任务。
 */
export function smartListSourceLists(
  smartList: SmartList | undefined,
  lists: TaskList[],
): TaskList[] {
  const listIds = new Set(smartList?.source_list_ids || []);
  const groupIds = new Set(smartList?.source_group_ids || []);
  return lists.filter((list) =>
    listIds.has(list.id) || (list.group_id !== null && groupIds.has(list.group_id)));
}

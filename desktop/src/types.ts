export type TaskView = "inbox" | "today" | "all" | "completed" | "trash";
export type TaskSort =
  | "manual"
  | "created_asc"
  | "created_desc"
  | "due_asc"
  | "priority_desc";

export interface Health {
  status: string;
  database: string;
}

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
}

export interface AuthToken {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  expires_at: string;
  refresh_token: string;
  refresh_expires_at: string;
  user: AuthUser;
}

export interface TaskList {
  id: string;
  name: string;
  color: string;
  system_type: "inbox" | null;
  group_id: string | null;
  sort_order: number;
  task_count: number;
  archived_at: string | null;
  deleted_at: string | null;
  deletion_batch_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ListGroup {
  id: string;
  name: string;
  sort_order: number;
  is_collapsed: boolean;
  created_at: string;
  updated_at: string;
}

export type SmartListStatus = "active" | "completed";
export type SmartListDateMode =
  | "none" | "overdue" | "today" | "tomorrow" | "this_week" | "next_7_days" | "range";

export interface SmartListFilters {
  statuses: SmartListStatus[];
  priorities: Array<0 | 1 | 3 | 5>;
  tag_ids: string[];
  date: { mode: SmartListDateMode; start?: string | null; end?: string | null } | null;
}

export interface SmartList {
  id: string;
  name: string;
  color: string;
  sort_order: number;
  source_list_ids: string[];
  /** 动态分组来源：包含分组下当前和以后新增的所有清单。 */
  source_group_ids: string[];
  filters: SmartListFilters;
  task_count: number;
  created_at: string;
  updated_at: string;
}

export interface SmartListInput {
  name: string;
  color: string;
  source_list_ids: string[];
  source_group_ids: string[];
  filters: SmartListFilters;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  created_at: string;
  updated_at: string;
}

export type TaskStatus = 0 | 1 | 2 | 3;

// PATCH /api/v1/tasks/{id} 只接受 0/1/3；进入 2 必须走 complete，离开 2 必须走 reopen。
export type TaskStatusPatch = Exclude<TaskStatus, 2>;

export interface ChecklistItem {
  id: string;
  title: string;
  is_completed: boolean;
  sort_order: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  list_id: string;
  title: string;
  description: string;
  due_at: string | null;
  is_all_day: boolean;
  reminder_at: string | null;
  priority: 0 | 1 | 3 | 5;
  status: TaskStatus;
  completed_at: string | null;
  sort_order: number;
  deleted_at: string | null;
  deletion_batch_id: string | null;
  tags: Tag[];
  checklist_items: ChecklistItem[];
  created_at: string;
  updated_at: string;
  recurrence_type: "daily" | "weekdays" | "weekly" | "monthly" | null;
  recurrence_start_date: string | null;
  recurrence_end_date: string | null;
  recurrence_weekday: number | null;
  recurrence_monthday: number | null;
  reminder_offset_minutes: number | null;
  source_task_id: string | null;
  occurrence_date: string | null;
  is_recurring_occurrence: boolean;
}

export interface TaskPage {
  items: Task[];
  next_cursor: string | null;
}

export interface CreateTaskInput {
  title: string;
  list_id?: string;
  priority?: 0 | 1 | 3 | 5;
  due_at?: string | null;
  is_all_day?: boolean;
  reminder_at?: string | null;
  recurrence_type?: "daily" | "weekdays" | "weekly" | "monthly" | null;
  recurrence_start_date?: string | null;
  recurrence_end_date?: string | null;
  recurrence_weekday?: number | null;
  recurrence_monthday?: number | null;
  reminder_offset_minutes?: number | null;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    fields: unknown;
  };
}

export type AgentRunLane = "attention" | "active" | "history";
export type AgentRunStatus =
  | "running"
  | "waiting_user"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "dismissed";

export interface AgentRun {
  id: string;
  source: string;
  title: string;
  summary: string;
  status: AgentRunStatus;
  version: number;
  session_ref: string | null;
  session_url: string | null;
  workspace_label: string | null;
  task_id: string | null;
  created_at: string;
  updated_at: string;
  status_changed_at: string;
}

export interface AgentRunPage {
  items: AgentRun[];
  next_cursor: string | null;
}

export interface AgentRunWriteResult {
  run_id: string;
  version: number;
}

export type AgentRunEventInput =
  | { type: "progress"; expected_version: number; summary: string }
  | { type: "wait"; expected_version: number; reason: string }
  | { type: "resume"; expected_version: number; summary: string }
  | {
      type: "finish";
      expected_version: number;
      outcome: "succeeded" | "failed" | "cancelled";
      summary: string;
    }
  | { type: "dismiss"; expected_version: number };

export type TaskPatch = Partial<{
  list_id: string;
  title: string;
  description: string;
  due_at: string | null;
  is_all_day: boolean;
  reminder_at: string | null;
  priority: 0 | 1 | 3 | 5;
  status: TaskStatusPatch;
  sort_order: number;
  tag_ids: string[];
  recurrence_type: "daily" | "weekdays" | "weekly" | "monthly" | null;
  recurrence_start_date: string | null;
  recurrence_end_date: string | null;
  recurrence_weekday: number | null;
  recurrence_monthday: number | null;
  reminder_offset_minutes: number | null;
}>;

export type ApiKeyScope = "todo_full" | "agent_reporter";

export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  scope: ApiKeyScope;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface ApiKeyCreated extends ApiKey {
  api_key: string;
}

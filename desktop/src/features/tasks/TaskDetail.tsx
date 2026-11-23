import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  CalendarDays,
  Check,
  CircleAlert,
  CircleDashed,
  List,
  LoaderCircle,
  Plus,
  Repeat2,
  RotateCcw,
  Star,
  Tag as TagIcon,
  X,
} from "lucide-react";
import { api } from "@/api";
import { queryKeys } from "@/query";
import { errorMessage } from "@/lib/error-utils";
import { invalidateSmartListTasks, invalidateTaskData, updateTaskListCache } from "@/lib/query-utils";
import {
  priorityLabels,
  tagColors,
  taskStatusEditableOptions,
  taskStatusLabels,
} from "@/lib/constants";
import { DateTimePicker } from "./DateTimePicker";
import type { ChecklistItem, Tag, Task, TaskList, TaskPatch, TaskStatusPatch } from "@/types";

interface EditorHandle {
  flush: () => Promise<boolean>;
}

function hasPatchValues(patch: TaskPatch) {
  return Object.keys(patch).length > 0;
}

function mergeInFlightPatches(inFlight: Map<number, TaskPatch>, afterRequestId: number) {
  let merged: TaskPatch = {};
  for (const [requestId, patch] of inFlight) {
    if (requestId > afterRequestId) merged = { ...merged, ...patch };
  }
  return merged;
}

function applyLocalPatch(base: Task, current: Task | null | undefined, patch: TaskPatch): Task {
  let next = { ...base };
  for (const [key, value] of Object.entries(patch) as [keyof TaskPatch, TaskPatch[keyof TaskPatch]][]) {
    if (key === "tag_ids") {
      if (current) next.tags = current.tags;
      continue;
    }
    next = { ...next, [key]: value } as Task;
  }
  return next;
}

function removeSupersededPatchValues(
  patch: TaskPatch,
  pending: TaskPatch,
  inFlight: Map<number, TaskPatch>,
  requestId: number,
) {
  let retryPatch: TaskPatch = {};
  for (const [key, value] of Object.entries(patch) as [keyof TaskPatch, TaskPatch[keyof TaskPatch]][]) {
    const hasPendingValue = Object.prototype.hasOwnProperty.call(pending, key);
    let hasNewerInFlightValue = false;
    for (const [otherRequestId, otherPatch] of inFlight) {
      if (otherRequestId > requestId && Object.prototype.hasOwnProperty.call(otherPatch, key)) {
        hasNewerInFlightValue = true;
        break;
      }
    }
    if (!hasPendingValue && !hasNewerInFlightValue) {
      retryPatch = { ...retryPatch, [key]: value };
    }
  }
  return retryPatch;
}

export const TaskDetail = forwardRef<EditorHandle, {
  taskId: string;
  lists: TaskList[];
  tags: Tag[];
  onClose: () => void;
  onDataChanged: () => void;
  hideToolbar?: boolean;
}>(function TaskDetail(
  { taskId, lists, tags, onClose, onDataChanged, hideToolbar },
  ref,
) {
  const queryClient = useQueryClient();
  const taskQuery = useQuery({ queryKey: queryKeys.task(taskId), queryFn: () => api.task(taskId) });
  const [draft, setDraft] = useState<Task | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "dirty" | "saving" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  const [tagMenu, setTagMenu] = useState(false);
  const pendingRef = useRef<TaskPatch>({});
  const inFlightRef = useRef(new Map<number, TaskPatch>());
  const saveRequestRef = useRef(0);
  const lastAppliedSaveRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const taskIdRef = useRef(taskId);
  const loadedTaskIdRef = useRef<string | undefined>(undefined);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const [editingTitle, setEditingTitle] = useState(false);

  const resizeTitleInput = useCallback(() => {
    const input = titleInputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }, []);

  useEffect(() => {
    taskIdRef.current = taskId;
    if (!taskQuery.data) return;

    const isNewTask = loadedTaskIdRef.current !== taskId;
    if (isNewTask) {
      loadedTaskIdRef.current = taskId;
      setDraft(taskQuery.data);
      setEditingTitle(false);
      pendingRef.current = {};
      inFlightRef.current.clear();
      lastAppliedSaveRef.current = 0;
      setSaveError("");
      setSaveState("idle");
      return;
    }

    if (hasPatchValues(pendingRef.current) || inFlightRef.current.size > 0) return;
    setDraft(taskQuery.data);
  }, [taskId, taskQuery.data]);

  const savePending = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timerRef.current);
    const patch = pendingRef.current;
    if (!hasPatchValues(patch)) return true;
    pendingRef.current = {};
    const savingTaskId = taskIdRef.current;
    const requestId = saveRequestRef.current + 1;
    saveRequestRef.current = requestId;
    inFlightRef.current.set(requestId, patch);
    setSaveState("saving");
    try {
      const saved = await api.updateTask(savingTaskId, patch);
      inFlightRef.current.delete(requestId);
      if (taskIdRef.current === savingTaskId) {
        if (requestId >= lastAppliedSaveRef.current) {
          lastAppliedSaveRef.current = requestId;
          const localPatch = {
            ...mergeInFlightPatches(inFlightRef.current, requestId),
            ...pendingRef.current,
          };
          setDraft((current) => {
            const next = applyLocalPatch(saved, current, localPatch);
            queryClient.setQueryData(queryKeys.task(saved.id), next);
            updateTaskListCache(queryClient, saved.id, next);
            return next;
          });
        }
        setSaveState(
          inFlightRef.current.size > 0 ? "saving" : hasPatchValues(pendingRef.current) ? "dirty" : "saved",
        );
      }
      void invalidateSmartListTasks(queryClient);
      return true;
    } catch (error) {
      inFlightRef.current.delete(requestId);
      const retryPatch = removeSupersededPatchValues(
        patch,
        pendingRef.current,
        inFlightRef.current,
        requestId,
      );
      pendingRef.current = { ...retryPatch, ...pendingRef.current };
      if (taskIdRef.current === savingTaskId) {
        setSaveError(errorMessage(error));
        setSaveState("error");
      }
      return false;
    }
  }, [queryClient]);

  useImperativeHandle(ref, () => ({ flush: savePending }), [savePending]);

  const schedule = <K extends keyof TaskPatch>(
    key: K,
    value: TaskPatch[K],
    options: { updateDraft?: boolean } = {},
  ) => {
    if (options.updateDraft !== false) {
      setDraft((current) => current ? { ...current, [key]: value } as Task : current);
    }
    if (key === "priority") {
      updateTaskListCache(queryClient, taskIdRef.current, {
        priority: value as Task["priority"],
      });
    }
    if (key === "title") {
      updateTaskListCache(queryClient, taskIdRef.current, {
        title: value as Task["title"],
      });
    }
    pendingRef.current = { ...pendingRef.current, [key]: value };
    setSaveState("dirty");
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void savePending(), 500);
  };

  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  useLayoutEffect(() => {
    if (!editingTitle) return;
    resizeTitleInput();
    const frame = window.requestAnimationFrame(resizeTitleInput);
    return () => window.cancelAnimationFrame(frame);
  }, [draft?.title, editingTitle, resizeTitleInput]);
  useEffect(() => {
    const input = titleInputRef.current;
    if (!input || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resizeTitleInput);
    observer.observe(input);
    return () => observer.disconnect();
  }, [editingTitle, resizeTitleInput]);
  useEffect(() => {
    if (!editingTitle) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [editingTitle]);

  const refreshDetail = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
    onDataChanged();
  };

  const checklistMutation = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: refreshDetail,
  });

  // 离开「已完成」只能走 reopen，不能通过 PATCH 提交 status=2。
  const reopenMutation = useMutation({
    mutationFn: () => api.reopenTask(taskIdRef.current),
    onSuccess: (task) => {
      setDraft(task);
      setSaveState("idle");
      queryClient.setQueryData(queryKeys.task(task.id), task);
      updateTaskListCache(queryClient, task.id, task);
      invalidateTaskData(queryClient, task.id);
      void invalidateSmartListTasks(queryClient);
    },
  });

  const reopenTask = useCallback(async () => {
    if (!(await savePending())) return;
    reopenMutation.mutate();
  }, [reopenMutation, savePending]);

  if (taskQuery.isPending || !draft) {
    return <PanelState icon={<LoaderCircle className="spin" />} title="正在加载详情" />;
  }
  if (taskQuery.isError) {
    return <PanelState icon={<CircleAlert />} title="详情加载失败" description={errorMessage(taskQuery.error)} />;
  }

  const readOnly = Boolean(draft.deleted_at);
  const selectedTagIds = new Set(draft.tags.map((tag) => tag.id));

  return (
    <div className="detail-content">
      {!hideToolbar && (
        <div className="detail-toolbar">
          <span>任务详情</span>
          <Button variant="ghost" size="icon-sm" className="icon-button" onClick={() => void onClose()} aria-label="关闭任务详情"><X /></Button>
        </div>
      )}
      {!editingTitle ? (
        <button
          type="button"
          className="detail-title-display"
          aria-label={readOnly ? "任务标题" : "编辑任务标题"}
          disabled={readOnly}
          style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", overflowWrap: "anywhere" }}
          onClick={() => {
            if (!readOnly) setEditingTitle(true);
          }}
          onKeyDown={(event) => {
            if (readOnly || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            setEditingTitle(true);
          }}
        >
          {draft.title || "未命名任务"}
        </button>
      ) : (
        <Textarea
          ref={titleInputRef}
          className="detail-title-input"
          value={draft.title}
          rows={1}
          wrap="soft"
          disabled={readOnly}
          onBlur={() => {
            setEditingTitle(false);
          }}
          onChange={(event) => {
            schedule("title", event.target.value);
            window.requestAnimationFrame(resizeTitleInput);
          }}
          aria-label="任务标题"
        />
      )}
      <div className="detail-properties">
        <DetailField label="截止日期" icon={<CalendarDays />}>
          <div className="date-row">
            <DateTimePicker
              label="截止日期"
              value={draft.due_at}
              allDay={draft.is_all_day}
              disabled={readOnly}
              onChange={(value) => schedule("due_at", value)}
            />
            <Label className="all-day-toggle">
              <Checkbox
                checked={draft.is_all_day}
                disabled={readOnly}
                onCheckedChange={(checked) => schedule("is_all_day", checked === true)}
                aria-label="全天"
              />
              全天
            </Label>
            {draft.due_at && !readOnly && (
              <Button variant="ghost" size="icon-sm" className="icon-button" onClick={() => { schedule("due_at", null); schedule("reminder_at", null); }} aria-label="清除截止日期"><X /></Button>
            )}
          </div>
        </DetailField>
        <DetailField label="提醒时间" icon={<Bell />}>
          <div className="date-row">
            <DateTimePicker
              label="提醒时间"
              value={draft.reminder_at}
              disabled={readOnly || !draft.due_at}
              max={draft.due_at}
              onChange={(value) => schedule("reminder_at", value)}
            />
            {draft.reminder_at && !readOnly && (
              <Button variant="ghost" size="icon-sm" className="icon-button" onClick={() => schedule("reminder_at", null)} aria-label="清除提醒时间"><X /></Button>
            )}
          </div>
        </DetailField>
        <DetailField label="循环" icon={<Repeat2 />}>
          <div className="date-row">
            <Select
              value={draft.recurrence_type || "none"}
              disabled={readOnly}
              onValueChange={(value) => {
                const kind = value === "none" ? null : value as "daily" | "weekdays" | "weekly" | "monthly";
                const start = draft.recurrence_start_date || (draft.due_at ? draft.due_at.slice(0, 10) : new Date().toLocaleDateString("en-CA"));
                schedule("recurrence_type", kind);
                schedule("recurrence_start_date", kind ? start : null);
                schedule("recurrence_weekday", kind === "weekly" ? new Date(`${start}T12:00:00`).getDay() === 0 ? 6 : new Date(`${start}T12:00:00`).getDay() - 1 : null);
                schedule("recurrence_monthday", kind === "monthly" ? Number(start.slice(8, 10)) : null);
              }}
            >
              <SelectTrigger className="detail-select" size="sm" aria-label="循环规则"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">不循环</SelectItem>
                <SelectItem value="daily">每天</SelectItem>
                <SelectItem value="weekdays">工作日</SelectItem>
                <SelectItem value="weekly">每周</SelectItem>
                <SelectItem value="monthly">每月</SelectItem>
              </SelectContent>
            </Select>
            {draft.recurrence_type && (
              <>
                <Input type="date" aria-label="循环开始日期" value={draft.recurrence_start_date || ""} disabled={readOnly} onChange={(event) => schedule("recurrence_start_date", event.target.value)} />
                <Input type="date" aria-label="循环结束日期" value={draft.recurrence_end_date || ""} min={draft.recurrence_start_date || undefined} disabled={readOnly} onChange={(event) => schedule("recurrence_end_date", event.target.value || null)} />
              </>
            )}
            {draft.recurrence_type === "weekly" && (
              <Select value={String(draft.recurrence_weekday ?? 0)} disabled={readOnly} onValueChange={(value) => schedule("recurrence_weekday", Number(value))}>
                <SelectTrigger className="detail-select" size="sm" aria-label="每周执行日"><SelectValue /></SelectTrigger>
                <SelectContent>{["周一", "周二", "周三", "周四", "周五", "周六", "周日"].map((label, index) => <SelectItem key={label} value={String(index)}>{label}</SelectItem>)}</SelectContent>
              </Select>
            )}
            {draft.recurrence_type === "monthly" && (
              <Select value={String(draft.recurrence_monthday ?? 1)} disabled={readOnly} onValueChange={(value) => schedule("recurrence_monthday", Number(value))}>
                <SelectTrigger className="detail-select" size="sm" aria-label="每月执行日"><SelectValue /></SelectTrigger>
                <SelectContent>{Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <SelectItem key={day} value={String(day)}>每月 {day} 日</SelectItem>)}</SelectContent>
              </Select>
            )}
            {draft.recurrence_type && !draft.is_all_day && (
              <Select value={String(draft.reminder_offset_minutes ?? -1)} disabled={readOnly} onValueChange={(value) => schedule("reminder_offset_minutes", Number(value) < 0 ? null : Number(value))}>
                <SelectTrigger className="detail-select" size="sm" aria-label="循环提醒"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="-1">不重复提醒</SelectItem>
                  <SelectItem value="0">到期时提醒</SelectItem>
                  <SelectItem value="10">提前 10 分钟</SelectItem>
                  <SelectItem value="30">提前 30 分钟</SelectItem>
                  <SelectItem value="60">提前 1 小时</SelectItem>
                  <SelectItem value="1440">提前 1 天</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
        </DetailField>
        <DetailField label="状态" icon={<CircleDashed />}>
          {draft.status === 2 ? (
            <div className="date-row">
              <span className="detail-status-current">{taskStatusLabels[2]}</span>
              {!readOnly && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={reopenMutation.isPending}
                  onClick={() => void reopenTask()}
                >
                  <RotateCcw /> 重新打开
                </Button>
              )}
              {reopenMutation.isError && (
                <span className="inline-error">{errorMessage(reopenMutation.error)}</span>
              )}
            </div>
          ) : (
            <Select
              value={String(draft.status)}
              disabled={readOnly}
              onValueChange={(value) =>
                schedule("status", Number(value) as TaskStatusPatch)
              }
            >
              <SelectTrigger className="detail-select" size="sm" aria-label="状态">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {taskStatusEditableOptions.map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {taskStatusLabels[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </DetailField>
        <DetailField label="优先级" icon={<Star />}>
          <Select
            value={String(draft.priority)}
            disabled={readOnly}
            onValueChange={(value) => schedule("priority", Number(value) as 0 | 1 | 3 | 5)}
          >
            <SelectTrigger className="detail-select" size="sm" aria-label="优先级">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[0, 1, 3, 5].map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {priorityLabels[value as 0 | 1 | 3 | 5]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </DetailField>
        <DetailField label="所属清单" icon={<List />}>
          <Select
            value={draft.list_id}
            disabled={readOnly}
            onValueChange={(value) => schedule("list_id", value)}
          >
            <SelectTrigger className="detail-select" size="sm" aria-label="所属清单">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {lists.map((list) => <SelectItem key={list.id} value={list.id}>{list.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </DetailField>
        <DetailField label="标签" icon={<TagIcon />}>
          <div className="tags-row">
            {draft.tags.map((tag) => (
              <Badge variant="secondary" className="tag-pill" key={tag.id}>
                <span className="tag-dot" style={{ backgroundColor: tag.color }} />
                {tag.name}
                {!readOnly && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => schedule("tag_ids", draft.tags.filter((item) => item.id !== tag.id).map((item) => item.id))}
                    aria-label={`移除标签 ${tag.name}`}
                  ><X /></Button>
                )}
              </Badge>
            ))}
            {!readOnly && (
              <Popover open={tagMenu} onOpenChange={setTagMenu}>
                <PopoverTrigger asChild>
                  <Button variant="secondary" size="sm" className="add-tag-button">
                    <Plus /> 添加
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="tag-popover">
                  <TagMenu
                    tags={tags}
                    selected={selectedTagIds}
                    onToggle={(tagId) => {
                      const next = new Set(selectedTagIds);
                      if (next.has(tagId)) next.delete(tagId); else next.add(tagId);
                      schedule("tag_ids", [...next]);
                      setDraft((current) => current ? { ...current, tags: tags.filter((tag) => next.has(tag.id)) } : current);
                    }}
                    onCreated={(tag) => {
                      queryClient.setQueryData<Tag[]>(queryKeys.tags, (old) => [...(old || []), tag]);
                      schedule("tag_ids", [...selectedTagIds, tag.id]);
                      setDraft((current) => current ? { ...current, tags: [...current.tags, tag] } : current);
                    }}
                  />
                </PopoverContent>
              </Popover>
            )}
          </div>
        </DetailField>
      </div>
      <Label className="detail-block">
        <span className="field-label">描述</span>
        <DescriptionEditor
          taskId={draft.id}
          value={draft.description}
          disabled={readOnly}
          onChange={(value) => schedule("description", value, { updateDraft: false })}
          placeholder="添加描述..."
          aria-label="任务描述"
        />
      </Label>
      {!readOnly && (
        <ChecklistEditor
          taskId={draft.id}
          items={draft.checklist_items}
          mutation={checklistMutation}
        />
      )}
      {!readOnly && (
        <SaveStatus
          state={saveState}
          error={saveError}
          onRetry={() => void savePending()}
        />
      )}
    </div>
  );
});

function DescriptionEditor({
  taskId,
  value,
  disabled,
  onChange,
  placeholder,
  "aria-label": ariaLabel,
}: {
  taskId: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  placeholder: string;
  "aria-label": string;
}) {
  const [localValue, setLocalValue] = useState(value);

  useEffect(() => {
    setLocalValue(value);
  }, [taskId, value]);

  return (
    <Textarea
      value={localValue}
      disabled={disabled}
      onChange={(event) => {
        setLocalValue(event.target.value);
        onChange(event.target.value);
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}

function DetailField({ label, icon, children }: { label: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="detail-field">
      <span className="field-icon">{icon}</span>
      <span className="detail-field-label">{label}</span>
      <div className="detail-field-value">{children}</div>
    </div>
  );
}

function ChecklistEditor({
  taskId,
  items,
  mutation,
}: {
  taskId: string;
  items: ChecklistItem[];
  mutation: ReturnType<typeof useMutation<unknown, Error, () => Promise<unknown>>>;
}) {
  const [newTitle, setNewTitle] = useState("");
  const ordered = [...items].sort((a, b) => a.sort_order - b.sort_order);
  const move = (index: number, direction: -1 | 1) => {
    const next = [...ordered];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    mutation.mutate(() => api.reorderItems(taskId, next.map((item) => item.id)));
  };
  return (
    <section className="checklist-section">
      <div className="field-label">检查项 ({items.filter((item) => item.is_completed).length}/{items.length})</div>
      {ordered.map((item, index) => (
        <div className={`checklist-item ${item.is_completed ? "completed" : ""}`} key={item.id}>
          <Checkbox
            checked={item.is_completed}
            className={`checkbox ${item.is_completed ? "checked" : ""}`}
            aria-label={item.is_completed ? "取消完成检查项" : "完成检查项"}
            onCheckedChange={() => mutation.mutate(() => api.updateItem(taskId, item.id, { is_completed: !item.is_completed }))}
          />
          <Input
            defaultValue={item.title}
            className="checklist-title-input"
            aria-label="检查项标题"
            onBlur={(event) => {
              const title = event.target.value.trim();
              if (title && title !== item.title) mutation.mutate(() => api.updateItem(taskId, item.id, { title }));
            }}
          />
          <Button variant="ghost" size="icon-sm" className="icon-button" disabled={index === 0} onClick={() => move(index, -1)} aria-label="上移检查项"><ArrowUp /></Button>
          <Button variant="ghost" size="icon-sm" className="icon-button" disabled={index === ordered.length - 1} onClick={() => move(index, 1)} aria-label="下移检查项"><ArrowDown /></Button>
          <Button variant="ghost" size="icon-sm" className="icon-button danger-text" onClick={() => mutation.mutate(() => api.deleteItem(taskId, item.id))} aria-label="删除检查项"><X /></Button>
        </div>
      ))}
      <form
        className="add-checklist"
        onSubmit={(event) => {
          event.preventDefault();
          const title = newTitle.trim();
          if (!title) return;
          mutation.mutate(() => api.createItem(taskId, title));
          setNewTitle("");
        }}
      >
        <Plus />
        <Input
          className="add-checklist-input"
          value={newTitle}
          onChange={(event) => setNewTitle(event.target.value)}
          placeholder="添加检查项"
          aria-label="添加检查项"
        />
      </form>
      {mutation.isError && <div className="inline-error">{errorMessage(mutation.error)}</div>}
    </section>
  );
}

function TagMenu({
  tags,
  selected,
  onToggle,
  onCreated,
}: {
  tags: Tag[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onCreated: (tag: Tag) => void;
}) {
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.createTag({ name: name.trim(), color: tagColors[tags.length % tagColors.length] }),
    onSuccess: (tag) => { setName(""); onCreated(tag); },
  });
  return (
    <div className="tag-menu">
      {tags.map((tag) => (
        <Label key={tag.id} className="tag-menu-item">
          <Checkbox checked={selected.has(tag.id)} onCheckedChange={() => onToggle(tag.id)} />
          <span className="tag-dot" style={{ backgroundColor: tag.color }} />
          {tag.name}
        </Label>
      ))}
      <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) create.mutate(); }}>
        <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="新标签名称" maxLength={50} />
        <Button variant="ghost" size="icon-sm" className="icon-button" aria-label="创建标签"><Plus /></Button>
      </form>
      {create.isError && <div className="inline-error">{errorMessage(create.error)}</div>}
    </div>
  );
}

function SaveStatus({ state, error, onRetry }: { state: string; error: string; onRetry: () => void }) {
  const [showSaved, setShowSaved] = useState(false);
  useEffect(() => {
    if (state !== "saved") {
      setShowSaved(false);
      return;
    }
    setShowSaved(true);
    const timer = window.setTimeout(() => setShowSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  if (state === "idle" || (state === "saved" && !showSaved)) return null;
  if (state === "saved") return <div className="save-status saved"><Check /> 已保存</div>;
  if (state === "saving") return <div className="save-status saving"><LoaderCircle className="spin" /> 保存中</div>;
  if (state === "dirty") return <div className="save-status dirty"><span /> 已修改</div>;
  return <div className="save-status error"><CircleAlert /> {error}<Button variant="link" size="sm" onClick={onRetry}>重试</Button></div>;
}

function PanelState({ icon, title, description }: { icon: React.ReactNode; title: string; description?: string }) {
  return <div className="panel-state"><div>{icon}</div><strong>{title}</strong>{description && <span>{description}</span>}</div>;
}

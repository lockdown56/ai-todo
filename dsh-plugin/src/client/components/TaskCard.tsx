/**
 * One task card on the board.
 *
 * The card is the row a user scans: title first, then the metadata that decides
 * what to do next (list, priority, due date, source issue). The workflow icon
 * advances the workflow one step; everything else lives in the overflow menu so
 * the card stays quiet.
 *
 * @module @local/task-board/client/components/TaskCard
 */
import type { DragEvent, ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueSummary, TaskSummary, TodoListMeta } from '../types.ts'
import { Menu } from './Menu.tsx'
import { TaskChecklist } from './TaskChecklist.tsx'
import type { ChecklistBinding } from './TaskChecklist.tsx'

/** Local `YYYY-MM-DD` for a due timestamp. */
function dueText(value: string | null): string {
  if (value === null || value === '') return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10)
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${parsed.getFullYear()}-${month}-${day}`
}

/** Whether a due date is already behind us. */
function isOverdue(value: string | null): boolean {
  if (value === null || value === '') return false
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return false
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return parsed.getTime() < today.getTime()
}

/** The short project label used in a source badge. */
export function sourceLabel(link: { project: string; iid: number }): string {
  const short = link.project.split('/').filter(part => part !== '').pop() ?? link.project
  return `${short}#${link.iid}`
}

/** The workflow columns and their labels, in display order. */
export const TASK_COLUMNS = [
  { status: 0, key: 'taskColumnTodo' },
  { status: 1, key: 'taskColumnDoing' },
  { status: 3, key: 'taskColumnReview' },
] as const

/** One task card. */
export function TaskCard({ t, task, issue, lists, busy, selected, dragging, checklist, onDragStart, onDragEnd, onSelect, onStatus, onComplete, onCopyId, onLink, onUnlink }: {
  t: Translate
  task: TaskSummary
  issue: IssueSummary | null
  lists: TodoListMeta[]
  busy: boolean
  selected: boolean
  dragging: boolean
  /** The checklist writes bound to this task. */
  checklist: ChecklistBinding
  onDragStart: (event: DragEvent<HTMLSpanElement>) => void
  onDragEnd: () => void
  onSelect: () => void
  onStatus: (status: 0 | 1 | 3) => void
  onComplete: () => void
  onCopyId: () => void
  onLink: () => void
  onUnlink: () => void
}): ReactNode {
  const due = dueText(task.dueAt)
  const overdue = task.status !== 2 && isOverdue(task.dueAt)
  const listName = task.listName !== ''
    ? task.listName
    : (lists.find(list => list.id === task.listId)?.name ?? '')
  const priorityLabel = task.priority === 5
    ? t('taskPriorityHigh')
    : task.priority === 3 ? t('taskPriorityMedium') : task.priority === 1 ? t('taskPriorityLow') : t('taskPriorityNone')
  const primary = task.status === 0
    ? { label: t('taskStart'), path: 'm9 5 11 7-11 7z', run: () => onStatus(1) }
    : task.status === 1
      ? { label: t('taskSubmitReview'), path: 'M4 12h15m-6-6 6 6-6 6', run: () => onStatus(3) }
      : { label: t('taskComplete'), path: 'm5 12 5 5L19 7', run: onComplete }
  const menu = [
    ...TASK_COLUMNS.filter(column => column.status !== task.status).map(column => ({
      key: column.key,
      label: format(t, t('taskMoveTo'), { status: t(column.key) }),
      disabled: busy,
      onSelect: () => onStatus(column.status),
    })),
    { key: 'complete', label: t('taskComplete'), disabled: busy, onSelect: onComplete },
    {
      key: 'link',
      label: task.link === null ? t('taskLinkIssue') : t('taskUnlinkIssue'),
      onSelect: task.link === null ? onLink : onUnlink,
    },
    { key: 'copy', label: t('taskCopyId'), onSelect: onCopyId },
  ]
  return (
    <div className={`tb-task${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}`}>
      <span
        className="tb-task-grip"
        aria-hidden="true"
        title={t('taskDrag')}
        draggable={!busy}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >⠿</span>
      <div
        className="tb-task-main"
        onClick={(event) => {
          // The title, the checklist controls, and the add field handle their
          // own clicks; only the quiet parts of the card open the drawer.
          const target = event?.target as { closest?: (selector: string) => unknown } | null
          if (target !== undefined && target !== null && typeof target.closest === 'function'
            && target.closest('button, input, label, textarea, a, select') !== null) {
            return
          }
          onSelect()
        }}
      >
        <button type="button" className="tb-task-title-btn" onClick={onSelect}>
          <span className="tb-task-title" title={task.title}>{task.title}</span>
        </button>
        {task.items.length === 0
          ? null
          : (
              <TaskChecklist
                t={t}
                taskId={task.id}
                items={task.items}
                variant="card"
                busy={checklist.busy}
                onToggle={checklist.onToggle}
                onAdd={checklist.onAdd}
                onRename={checklist.onRename}
                onDelete={checklist.onDelete}
              />
            )}
        <span className="tb-task-meta">
          {listName === '' ? null : <span className="tb-chip tb-task-list" title={listName}>{listName}</span>}
          {task.priority === 0 ? null : <span className={`tb-chip${task.priority >= 3 ? ' is-strong' : ''}`}>{priorityLabel}</span>}
          {due === '' ? null : (
            <span className={`tb-chip${overdue ? ' is-error' : ''}`}>
              {overdue ? t('taskOverdue') : format(t, t('taskDueLabel'), { date: due })}
            </span>
          )}
          {task.link === null
            ? null
            : (
                <span
                  className={`tb-chip tb-source${issue?.state === 'closed' ? ' is-closed' : ''}`}
                  title={issue === null ? task.link.url : issue.title}
                >
                  {sourceLabel(task.link)}
                </span>
              )}
        </span>
      </div>
      <div className="tb-task-actions">
        <button
          type="button"
          className="tb-btn tb-btn--ghost tb-task-primary"
          aria-label={primary.label}
          title={primary.label}
          aria-busy={busy}
          disabled={busy}
          onClick={primary.run}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={primary.path} />
          </svg>
        </button>
        <Menu label="⋯" ariaLabel={t('taskMore')} items={menu} floating />
      </div>
    </div>
  )
}

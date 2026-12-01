/**
 * The task detail drawer.
 *
 * It shows one task's fields, its source issue, and the prompt a session starts
 * from. Editing the fields happens in the task dialog; this panel is where the
 * workflow status, the issue link, and the session hand-off live.
 *
 * @module @local/task-board/client/components/TaskDetailPanel
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueSummary, TaskSummary, TodoListMeta, WorkspacePicker } from '../types.ts'
import { PromptFields } from './PromptFields.tsx'
import { sourceLabel } from './TaskCard.tsx'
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

/** One task's detail drawer. */
export function TaskDetailPanel({ t, task, issue, lists, busy, checklist, prompt, generating, starting, extra, workspaceProjects, workspaceChoices, onExtraChange, onClose, onStatus, onComplete, onReopen, onEdit, onLink, onUnlink, onCopyId, onGenerate, onCopy, onStartSession }: {
  t: Translate
  task: TaskSummary
  issue: IssueSummary | null
  lists: TodoListMeta[]
  busy: boolean
  /** The checklist writes bound to this task. */
  checklist: ChecklistBinding
  prompt: { prompt: string; context: Record<string, string> | null }
  generating: boolean
  starting: boolean
  extra: string
  workspaceProjects: Array<{ path: string; workspaceId: string }>
  workspaceChoices: WorkspacePicker['choices']
  onExtraChange: (value: string) => void
  onClose: () => void
  onStatus: (status: 0 | 1 | 3) => void
  onComplete: () => void
  onReopen: () => void
  onEdit: () => void
  onLink: () => void
  onUnlink: () => void
  onCopyId: () => void
  onGenerate: (branch: string) => void
  onCopy: (kind: 'prompt' | 'context') => void
  onStartSession: (workspaceId: string) => void
}): ReactNode {
  const [branch, setBranch] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const matchingProjects = workspaceId === '' ? [] : workspaceProjects.filter(project => project.workspaceId === workspaceId)
  const branchProject = task.link?.project ?? (matchingProjects.length === 1 ? matchingProjects[0].path : '')
  const listName = task.listName !== ''
    ? task.listName
    : (lists.find(list => list.id === task.listId)?.name ?? '')
  const priorityLabel = task.priority === 5
    ? t('taskPriorityHigh')
    : task.priority === 3 ? t('taskPriorityMedium') : task.priority === 1 ? t('taskPriorityLow') : t('taskPriorityNone')
  const done = task.status === 2
  const closedHint = task.link !== null && issue?.state === 'closed' && !done
  return (
    <>
      <div className="tb-drawer-backdrop" role="presentation" onClick={onClose} />
      <aside className="tb-drawer" role="dialog" aria-modal="false" aria-label={task.title}>
        <div className="tb-drawer-head">
          <h2 className="tb-drawer-title">{task.title}</h2>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('taskClose')} onClick={onClose}>×</button>
        </div>

        <div className="tb-status-row" role="group" aria-label={t('taskStatusChanged')}>
          {([0, 1, 3] as const).map(value => (
            <button
              key={value}
              type="button"
              className={`tb-btn${task.status === value ? ' tb-btn--primary' : ''}`}
              aria-pressed={task.status === value}
              disabled={busy}
              onClick={() => onStatus(value)}
            >
              {value === 0 ? t('taskColumnTodo') : value === 1 ? t('taskColumnDoing') : t('taskColumnReview')}
            </button>
          ))}
          <button
            type="button"
            className="tb-btn tb-btn--ghost"
            disabled={busy}
            onClick={done ? onReopen : onComplete}
          >
            {done ? t('taskReopen') : t('taskComplete')}
          </button>
        </div>

        {closedHint ? <p className="tb-hint tb-hint--warn">{t('taskIssueClosedHint')}</p> : null}

        <div className="tb-section">
          <h3 className="tb-section-title">{t('taskLinkedTo')}</h3>
          {task.link === null
            ? (
                <div className="tb-actions">
                  <span className="tb-hint">{t('taskNoSource')}</span>
                  <button type="button" className="tb-btn" onClick={onLink}>{t('taskLinkIssue')}</button>
                </div>
              )
            : (
                <div className="tb-actions">
                  <span className={`tb-chip tb-source${issue?.state === 'closed' ? ' is-closed' : ''}`}>
                    {sourceLabel(task.link)}
                  </span>
                  <span className="tb-hint">{issue === null ? task.link.url : issue.title}</span>
                  <button type="button" className="tb-btn tb-btn--ghost" disabled={busy} onClick={onUnlink}>
                    {t('taskUnlinkIssue')}
                  </button>
                </div>
              )}
        </div>

        <div className="tb-section">
          <h3 className="tb-section-title">{t('taskEditTitle')}</h3>
          <div className="tb-meta-grid">
            <span>{`${t('taskList')}: ${listName === '' ? '—' : listName}`}</span>
            <span>{`${t('taskPriority')}: ${priorityLabel}`}</span>
            <span>{`${t('taskDue')}: ${dueText(task.dueAt) || t('taskNoDue')}`}</span>
          </div>
          {task.description.trim() === ''
            ? <p className="tb-hint">{t('taskNoDescription')}</p>
            : <div className="tb-prose">{task.description}</div>}
          <div className="tb-actions">
            <button type="button" className="tb-btn" onClick={onEdit}>{t('taskEditTitle')}</button>
            <button type="button" className="tb-btn tb-btn--ghost" onClick={onCopyId}>{t('taskCopyId')}</button>
          </div>
        </div>

        <div className="tb-section">
          <TaskChecklist
            t={t}
            taskId={task.id}
            items={task.items}
            variant="detail"
            busy={checklist.busy}
            onToggle={checklist.onToggle}
            onAdd={checklist.onAdd}
            onRename={checklist.onRename}
            onDelete={checklist.onDelete}
          />
        </div>

        <div className="tb-section">
          <h3 className="tb-section-title">{t('taskPromptTitle')}</h3>
          <PromptFields
            t={t}
            workspace={{
              choices: workspaceChoices,
              value: workspaceId,
              onChange: value => {
                setWorkspaceId(value)
                if (task.link === null && value !== workspaceId) setBranch('')
              },
            }}
            project={branchProject}
            branch={branch}
            extra={extra}
            extraLabel={t('taskPromptExtra')}
            onBranchChange={setBranch}
            onExtraChange={onExtraChange}
          />
          <div className="tb-actions">
            <button type="button" className="tb-btn" disabled={generating} onClick={() => onGenerate(branch)}>
              {generating ? t('taskGenerating') : t('taskGenerate')}
            </button>
          </div>
          {prompt.prompt === ''
            ? <p className="tb-hint">{t('taskPromptEmpty')}</p>
            : (
                <>
                  <textarea className="tb-textarea tb-textarea--mono" rows={12} readOnly value={prompt.prompt} />
                  <div className="tb-actions">
                    <button type="button" className="tb-btn" onClick={() => onCopy('prompt')}>{t('taskCopyPrompt')}</button>
                    <button type="button" className="tb-btn" onClick={() => onCopy('context')}>{t('taskCopyContext')}</button>
                    <button
                      type="button"
                      className="tb-btn tb-btn--primary"
                      disabled={starting}
                      onClick={() => onStartSession(workspaceId)}
                    >
                      {starting ? t('taskStarting') : t('taskStartSession')}
                    </button>
                  </div>
                </>
              )}
          <p className="tb-hint">{t('taskSessionHint')}</p>
        </div>

        {issue === null ? null : (
          <p className="tb-hint">
            {format(t, t('taskLinked'), { ref: sourceLabel({ project: issue.project, iid: issue.iid }) })}
          </p>
        )}
      </aside>
    </>
  )
}

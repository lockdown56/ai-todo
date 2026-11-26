/**
 * The detail column.
 *
 * It is kept out of the page component so the page's state hooks stay readable:
 * everything here arrives as props and leaves through the callbacks, and the
 * component holds no state of its own.
 *
 * @module @local/task-board/client/components/IssueDetail
 */
import type { ReactNode, RefObject } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import { dateText } from '../locales/index.ts'
import type {
  Candidates,
  Detail,
  IssueNote,
  PromptBusy,
  PromptState,
  TaskSummary,
  WorkspacePicker,
} from '../types.ts'
import { Field } from './Banner.tsx'
import { PromptPanel } from './PromptPanel.tsx'

/** The edit form the header's Edit button fills. */
export interface EditForm {
  title: string
  description: string
}

/** Everything the detail column renders or calls. */
export interface IssueDetailProps {
  t: Translate
  detail: Detail | null
  detailError: string | null
  detailLoading: boolean
  editor: string | null
  editForm: EditForm
  saving: boolean
  stateBusy: boolean
  commentBody: string
  commenting: boolean
  candidates: Candidates | null
  labelBusy: string
  promptState: PromptState
  busy: PromptBusy
  workspace: WorkspacePicker
  setEditForm: (next: EditForm | ((current: EditForm) => EditForm)) => void
  setEditor: (next: string | null) => void
  setCommentBody: (value: string) => void
  setPromptState: (next: PromptState | ((current: PromptState) => PromptState)) => void
  onSaveEdit: () => void
  onToggleState: () => void
  onPostComment: () => void
  onChangeLabel: (name: string, add: boolean) => void
  onChangeAssignee: (ids: number[]) => void
  onChangeMilestone: (id: number) => void
  onGenerate: () => void
  onCopy: (kind: 'prompt' | 'context') => void
  onStartSession: () => void
  onCopyLink: () => void
  onBranchChange: (value: string) => void
  onExtraChange: (value: string) => void
  onReload: () => void
  /** AI 清单 tasks linked to this issue. */
  linkedTasks: TaskSummary[]
  linkedTasksSectionRef: RefObject<HTMLDivElement>
  linkedTasksBusy: boolean
  linkedTasksError: string | null
  linkedTasksShowDone: boolean
  onToggleLinkedTasksDone: () => void
  onCreateTask: () => void
  onOpenTask: (taskId: string) => void
}

/** Render the detail column. */
export function IssueDetail(props: IssueDetailProps): ReactNode {
  const {
    t, detail, detailError, detailLoading, editor, editForm, saving, stateBusy,
    commentBody, commenting, candidates, labelBusy, promptState, busy,
  } = props
  if (detailError !== null) {
    return (
      <div className="tb-empty" role="alert">
        <span className="tb-empty-title">{t('errorPrefix').replace('{message}', '')}</span>
        <span>{detailError}</span>
        <button type="button" className="tb-btn" onClick={props.onReload}>{t('retry')}</button>
      </div>
    )
  }
  if (detail === null) {
    return (
      <div className="tb-empty">
        <span className="tb-empty-title">{detailLoading ? t('loading') : t('selectIssue')}</span>
        <span>{t('selectIssueBody')}</span>
      </div>
    )
  }
  const issue = detail.issue
  const closed = issue.state === 'closed'
  const knownLabels = new Set(issue.labels)
  const addableLabels = (candidates?.labels ?? []).filter(label => !knownLabels.has(label.name))
  const currentMilestone = (candidates?.milestones ?? []).find(entry => entry.title === issue.milestone)
  // A milestone the project list does not carry keeps its title as the value,
  // so the select shows the real milestone instead of falling back to "none".
  const milestoneValue = currentMilestone !== undefined
    ? String(currentMilestone.id)
    : issue.milestone !== null ? issue.milestone : ''

  return (
    <>
      <div className="tb-issue-header tb-section">
        <div className="tb-issue-reference">{`${issue.project} #${issue.iid}`}</div>
        <h2 className="tb-detail-title">{issue.title}</h2>
        <div className="tb-detail-meta">
          <span className={`tb-chip ${closed ? 'tb-chip--muted' : 'is-done'}`}>{closed ? t('statusClosed') : t('statusOpen')}</span>
          {issue.confidential ? <span className="tb-chip">{t('confidential')}</span> : null}
          <span>{dateText(issue.updatedAt)}</span>
        </div>
        <div className="tb-actions">
          {issue.webUrl === ''
            ? null
            : (
                <a
                  className="tb-btn tb-btn--ghost"
                  href={issue.webUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {t('openInGitLab')}
                </a>
              )}
          <button type="button" className="tb-btn tb-btn--ghost" onClick={props.onCopyLink}>
            {t('copyLink')}
          </button>
          <button
            type="button"
            className="tb-btn tb-btn--ghost"
            disabled={stateBusy}
            onClick={props.onToggleState}
          >
            {stateBusy ? t('closing') : closed ? t('reopenIssue') : t('closeIssue')}
          </button>
          <button
            type="button"
            className="tb-btn tb-btn--ghost"
            onClick={() => {
              props.setEditForm({ title: issue.title, description: issue.description })
              props.setEditor('edit')
            }}
          >
            {t('edit')}
          </button>
          <button type="button" className="tb-btn tb-btn--primary" onClick={props.onCreateTask}>
            {t('rowMenuCreateTask')}
          </button>
        </div>
      </div>
      <div className="tb-issue-layout">
        <div className="tb-issue-main">
          {editor === 'edit'
            ? (
                <div className="tb-card">
                  <h3 className="tb-section-title">{t('editTitle')}</h3>
                  <Field label={t('editTitleLabel')}>
                    <input
                      className="tb-input"
                      type="text"
                      value={editForm.title}
                      onChange={event => props.setEditForm(current => ({ ...current, title: event.target.value }))}
                    />
                  </Field>
                  <Field label={t('editDescriptionLabel')}>
                    <textarea
                      className="tb-textarea"
                      rows={10}
                      value={editForm.description}
                      onChange={event => props.setEditForm(current => ({ ...current, description: event.target.value }))}
                    />
                  </Field>
                  <div className="tb-actions">
                    <button
                      type="button"
                      className="tb-btn tb-btn--primary"
                      disabled={saving}
                      onClick={props.onSaveEdit}
                    >
                      {saving ? t('saving') : t('save')}
                    </button>
                    <button
                      type="button"
                      className="tb-btn"
                      disabled={saving}
                      onClick={() => props.setEditor(null)}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )
            : null}
          <div className="tb-card tb-issue-description">
            <h3 className="tb-section-title">{t('description')}</h3>
            {detail.issue.description.trim() === ''
              ? <p className="tb-hint">{t('descriptionEmpty')}</p>
              : <div className="tb-prose">{detail.issue.description}</div>}
            {detail.descriptionTruncated ? <p className="tb-hint">{t('descriptionTruncated')}</p> : null}
          </div>
          <div className="tb-section tb-issue-discussion">
            <h3 className="tb-section-title">{t('notes')}</h3>
            {detail.notes.length === 0
              ? <p className="tb-hint">{t('notesEmpty')}</p>
              : (
                  <div className="tb-card">
                    {detail.notes.map((note: IssueNote) => (
                      <div key={note.id} className="tb-note">
                        <span className="tb-note-meta">
                          {`${note.author === null ? 'unknown' : note.author.username} · ${dateText(note.createdAt)}`
                            + `${note.system ? ' · system' : ''}${note.truncated ? ` · ${t('bytesTruncated')}` : ''}`}
                        </span>
                        <div className="tb-prose">{note.body}</div>
                      </div>
                    ))}
                  </div>
                )}
            {detail.notesTruncated
              ? <p className="tb-hint">{format(t, t('notesTruncated'), { count: detail.notes.length })}</p>
              : null}
            <div className="tb-card">
              <h3 className="tb-section-title">{t('commentTitle')}</h3>
              <textarea
                className="tb-textarea"
                rows={4}
                value={commentBody}
                placeholder={t('commentPlaceholder')}
                onChange={event => props.setCommentBody(event.target.value)}
              />
              <div className="tb-actions">
                <button
                  type="button"
                  className="tb-btn tb-btn--primary"
                  disabled={commenting || commentBody.trim() === ''}
                  onClick={props.onPostComment}
                >
                  {commenting ? t('commenting') : t('commentSubmit')}
                </button>
              </div>
            </div>
          </div>
          <PromptPanel
            t={t}
            project={issue.project}
            state={{
              ...promptState,
              setPrompt: value => props.setPromptState(current => ({ ...current, prompt: value })),
            }}
            onGenerate={props.onGenerate}
            onExtraChange={props.onExtraChange}
            onBranchChange={props.onBranchChange}
            onStartSession={props.onStartSession}
            onCopy={props.onCopy}
            busy={busy}
            workspace={props.workspace}
          />
        </div>
        <aside className="tb-card tb-issue-sidebar">
          <div className="tb-section">
            <h3 className="tb-section-title">{t('labels')}</h3>
            <div className="tb-labels">
              {issue.labels.length === 0
                ? <span className="tb-hint">{t('noLabels')}</span>
                : issue.labels.map(label => (
                    <span key={label} className="tb-label-chip">
                      <span
                        className="tb-label-dot"
                        style={{
                          background: (candidates?.labels ?? []).find(entry => entry.name === label)?.color
                            || 'var(--dsw-alias-state-idle-primary)',
                        }}
                      />
                      <span>{label}</span>
                      <button
                        type="button"
                        className="tb-label-x"
                        aria-label={`${t('removedLabel')}: ${label}`}
                        disabled={labelBusy === label}
                        onClick={() => props.onChangeLabel(label, false)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
            </div>
            {addableLabels.length > 0
              ? (
                  <select
                    className="tb-select"
                    value=""
                    aria-label={t('addedLabel')}
                    disabled={labelBusy !== ''}
                    onChange={(event) => {
                      if (event.target.value !== '') props.onChangeLabel(event.target.value, true)
                    }}
                  >
                    <option value="">{t('addedLabel')}</option>
                    {addableLabels.map(label => <option key={label.name} value={label.name}>{label.name}</option>)}
                  </select>
                )
              : null}
          </div>
          <div className="tb-section">
            <h3 className="tb-section-title">{t('assignee')}</h3>
            {issue.assignees.length > 0
              ? (
                  <div className="tb-labels">
                    {issue.assignees.map(person => (
                      <span key={person.username} className="tb-label-chip">
                        <span>{person.name === person.username ? person.username : `${person.name} (${person.username})`}</span>
                        <button
                          type="button"
                          className="tb-label-x"
                          aria-label={`${t('removeAssignee')}: ${person.username}`}
                          onClick={() => props.onChangeAssignee([...issue.assignees]
                            .filter(other => other.username !== person.username)
                            .map(other => (candidates?.members ?? []).find(member => member.username === other.username)?.id)
                            .filter((id): id is number => typeof id === 'number'))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )
              : <span className="tb-hint">{t('noAssignees')}</span>}
            {/* Removing a name the project list does not carry would silently drop
                every assignee, so only offer the picker when the list can address them. */}
            {(candidates?.members ?? []).length > 0
              ? (
                  <select
                    className="tb-select"
                    value=""
                    aria-label={t('addAssignee')}
                    onChange={(event) => {
                      const id = Number(event.target.value)
                      if (!Number.isSafeInteger(id) || id <= 0) return
                      const current = issue.assignees
                        .map(person => (candidates?.members ?? []).find(member => member.username === person.username)?.id)
                        .filter((value): value is number => typeof value === 'number')
                      props.onChangeAssignee([...new Set([...current, id])])
                    }}
                  >
                    <option value="">{t('addAssignee')}</option>
                    {(candidates?.members ?? [])
                      .filter(member => !issue.assignees.some(person => person.username === member.username))
                      .map(member => (
                        <option key={member.id} value={String(member.id)}>
                          {member.name === member.username ? member.username : `${member.name} (${member.username})`}
                        </option>
                      ))}
                  </select>
                )
              : null}
            <Field label={t('milestone')}>
              <select
                className="tb-select"
                value={milestoneValue}
                onChange={(event) => {
                  const value = event.target.value
                  props.onChangeMilestone(value === '' ? 0 : Number(value))
                }}
              >
                <option value="">{t('noMilestone')}</option>
                {/* The project's milestone list can lag an issue's own milestone, so
                    keep the current title as an option instead of showing "none". */}
                {issue.milestone !== null && currentMilestone === undefined
                  ? (
                      <option key="current" value={String(issue.milestone)}>
                        {`${issue.milestone}${t('milestoneUnlisted')}`}
                      </option>
                    )
                  : null}
                {(candidates?.milestones ?? []).map(milestone => (
                  <option key={milestone.id} value={String(milestone.id)}>
                    {`${milestone.title}${milestone.state === 'closed' ? ` ${t('milestoneClosed')}` : ''}`}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="tb-section tb-linked-tasks-section" ref={props.linkedTasksSectionRef} tabIndex={-1}>
            <div className="tb-section-head">
              <h3 className="tb-section-title">{t('linkedTasks')}</h3>
              <button
                type="button"
                className="tb-btn tb-btn--ghost"
                disabled={props.linkedTasksBusy}
                onClick={props.onToggleLinkedTasksDone}
              >
                {props.linkedTasksShowDone ? t('linkedTasksHideDone') : t('linkedTasksShowDone')}
              </button>
            </div>
            {props.linkedTasksError === null
              ? null
              : <p className="tb-hint tb-hint--warn" role="alert">{props.linkedTasksError}</p>}
            {props.linkedTasksBusy && props.linkedTasks.length === 0
              ? <p className="tb-hint">{t('loading')}</p>
              : props.linkedTasks.length === 0
                ? <p className="tb-hint">{t('linkedTasksEmpty')}</p>
                : (
                    <div className="tb-linked-tasks">
                      {props.linkedTasks.map(task => (
                        <button
                          key={task.id}
                          type="button"
                          className="tb-linked-task"
                          onClick={() => props.onOpenTask(task.id)}
                        >
                          <span className={`tb-chip${task.status === 2 ? ' is-done' : ''}`}>
                            {task.status === 2
                              ? t('taskStatusDone')
                              : task.status === 1
                                ? t('taskStatusDoing')
                                : task.status === 3 ? t('taskStatusReview') : t('taskStatusTodo')}
                          </span>
                          <span className="tb-linked-task-title">{task.title}</span>
                          {task.listName === '' ? null : <span className="tb-hint">{task.listName}</span>}
                        </button>
                      ))}
                    </div>
                  )}
          </div>
        </aside>
      </div>
    </>
  )
}

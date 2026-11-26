/**
 * One issue row in the Issue view.
 *
 * The row keeps the whole row clickable for selection and adds a small overflow
 * menu next to it: create a task for the issue, add a label, close or reopen it,
 * and copy the link. The page resolves which project an action addresses, because
 * an unfiltered list spans every project.
 *
 * @module @local/task-board/client/components/IssueRow
 */
import type { ReactNode } from 'react'
import { dateText } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueSummary } from '../types.ts'
import { Menu } from './Menu.tsx'

/** One issue row in the list column. */
export function IssueRow({ t, issue, selected, taskCount, onSelect, onOpenLinkedTasks, onCreateTask, onAddLabel, onToggleState, onCopyLink }: {
  t: Translate
  issue: IssueSummary
  selected: boolean
  /** How many tasks point at this issue, including completed tasks. */
  taskCount: number
  onSelect: () => void
  onOpenLinkedTasks: () => void
  onCreateTask: () => void
  onAddLabel: () => void
  onToggleState: () => void
  onCopyLink: () => void
}): ReactNode {
  const closed = issue.state === 'closed'
  return (
    <div className="tb-row-shell">
      <button
        type="button"
        className={`tb-row${selected ? ' is-selected' : ''}`}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
      >
        <span className="tb-row-reference">
          <span className={`tb-dot${closed ? ' is-closed' : ''}`} aria-hidden="true" />
          <span className="tb-iid">{`#${issue.iid}`}</span>
          <span className="tb-row-project" title={issue.project}>{issue.project}</span>
          <span className="tb-visually-hidden">{closed ? t('statusClosed') : t('statusOpen')}</span>
        </span>
        <span className="tb-row-title" title={issue.title}>{issue.title}</span>
      </button>
      <div className="tb-row-meta">
        {issue.assignees.length === 0
          ? null
          : <span className="tb-row-assignees">{issue.assignees.map(person => person.username).join(', ')}</span>}
        <span>{dateText(issue.updatedAt)}</span>
        {taskCount > 0 && (
          <button type="button" className="tb-btn tb-chip tb-chip--task" onClick={onOpenLinkedTasks}>
            {`${t('linkedTasks')} ${taskCount}`}
          </button>
        )}
      </div>
      <Menu
        label="⋯"
        ariaLabel={t('rowMore')}
        floating
        items={[
          { key: 'task', label: t('rowMenuCreateTask'), onSelect: onCreateTask },
          { key: 'label', label: t('rowMenuAddLabel'), onSelect: onAddLabel },
          {
            key: 'state',
            label: closed ? t('rowMenuReopen') : t('rowMenuClose'),
            onSelect: onToggleState,
          },
          { key: 'copy', label: t('rowMenuCopyLink'), onSelect: onCopyLink },
        ]}
      />
    </div>
  )
}

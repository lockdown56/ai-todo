/**
 * The issue picker: link one task to a GitLab issue that is already on the board.
 *
 * It searches the synced issue cache only; a project the board never saw cannot
 * be linked until someone syncs it. That keeps picking instant and offline.
 *
 * @module @local/task-board/client/components/IssuePicker
 */
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueSummary } from '../types.ts'

/** One pickable issue row. */
function label(issue: IssueSummary): string {
  return `#${issue.iid} ${issue.title}`
}

/** The issue picker dialog. */
export function IssuePicker({ t, issues, onPick, onClose }: {
  t: Translate
  issues: IssueSummary[]
  onPick: (issue: IssueSummary) => void
  onClose: () => void
}): ReactNode {
  const [search, setSearch] = useState('')
  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const filtered = needle === ''
      ? issues
      : issues.filter(issue => (
          issue.title.toLowerCase().includes(needle)
          || String(issue.iid).includes(needle)
          || issue.project.toLowerCase().includes(needle)
        ))
    return filtered.slice(0, 40)
  }, [issues, search])
  return (
    <div
      className="tb-dialog-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="tb-dialog tb-dialog--picker" role="dialog" aria-modal="true" aria-label={t('issuePickerTitle')}>
        <div className="tb-dialog-head">
          <h2 className="tb-dialog-title">{t('issuePickerTitle')}</h2>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('taskCancel')} onClick={onClose}>×</button>
        </div>
        <p className="tb-dialog-hint">
          {`${format(t, t('issuePickerInCache'), { count: issues.length })} · ${t('issuePickerHint')}`}
        </p>
        <input
          className="tb-input"
          type="search"
          value={search}
          placeholder={t('issuePickerSearch')}
          aria-label={t('issuePickerSearch')}
          onChange={event => setSearch(event.target.value)}
        />
        {matches.length === 0
          ? <p className="tb-hint">{t('issuePickerEmpty')}</p>
          : (
              <div className="tb-picker-list" role="listbox" aria-label={t('issuePickerTitle')}>
                {matches.map(issue => (
                  <button
                    key={`${issue.project}#${issue.iid}`}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="tb-picker-item"
                    onClick={() => onPick(issue)}
                  >
                    <span className="tb-picker-title">{label(issue)}</span>
                    <span className="tb-picker-meta">
                      <span>{issue.project}</span>
                      <span>{issue.state === 'closed' ? t('statusClosed') : t('statusOpen')}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
      </div>
    </div>
  )
}

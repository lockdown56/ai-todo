/**
 * The filter manager: every saved filter in one place.
 *
 * The toolbar dropdown is for switching quickly; this panel is for looking after
 * the whole set — see each filter's conditions at a glance, switch to one, edit
 * or delete it, or start a new one — without switching the list first just to
 * find out what a name means.
 *
 * @module @local/task-board/client/components/FilterManagerDialog
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { countConditions, ruleSummary } from '../filter-labels.ts'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueFilterDefinition } from '../types.ts'

/**
 * "1 filter" / "N filters", or "1 condition" / "N conditions".
 *
 * The dictionaries carry a separate one-item string because English cannot
 * pluralise a `{count}` template.
 * @param t - translate function.
 * @param count - how many things there are.
 * @param many - the dictionary key of the plural form.
 * @returns the counted phrase.
 */
function countText(t: Translate, count: number, many: 'filterManagerCount' | 'filterManagerConditions'): string {
  if (count === 1) {
    return t(many === 'filterManagerCount' ? 'filterManagerCountOne' : 'filterManagerConditionOne')
  }
  return format(t, t(many), { count })
}

/** How a filter's read targets read on one line. */
function readTargetsText(t: Translate, filter: IssueFilterDefinition): string {
  if (filter.projects.length === 0) return t('filterManagerReadAll')
  if (filter.projects.length === 1) {
    return format(t, t('filterManagerReadOne'), { project: filter.projects[0] ?? '' })
  }
  return format(t, t('filterManagerReadMany'), { count: filter.projects.length })
}

/** The filter manager dialog. */
export function FilterManagerDialog({ t, filters, activeId, busy, error, onUse, onCreate, onEdit, onDelete, onClose }: {
  t: Translate
  filters: IssueFilterDefinition[]
  /** The filter the Issue view is showing; '' is the unfiltered list. */
  activeId: string
  busy: boolean
  error: string | null
  /** Switch the Issue view to a filter id, or to '' for every issue. */
  onUse: (filterId: string) => void
  onCreate: () => void
  onEdit: (filter: IssueFilterDefinition) => void
  onDelete: (filter: IssueFilterDefinition) => void
  onClose: () => void
}): ReactNode {
  // Deleting is the one irreversible action here, so it takes two clicks and
  // the confirmation belongs to the row it would remove. A second click on a
  // different row moves the confirmation there instead of arming two rows.
  const [confirmId, setConfirmId] = useState('')

  return (
    <div
      className="tb-dialog-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        className="tb-dialog tb-dialog--filters"
        role="dialog"
        aria-modal="true"
        aria-label={t('filterManagerTitle')}
      >
        <div className="tb-dialog-head">
          <h2 className="tb-dialog-title">{t('filterManagerTitle')}</h2>
          <span className="tb-hint">{countText(t, filters.length, 'filterManagerCount')}</span>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('filterManagerClose')} onClick={onClose}>×</button>
        </div>
        <p className="tb-dialog-hint">{t('filterManagerHint')}</p>

        {error === null ? null : <p className="tb-dialog-error" role="alert">{error}</p>}

        <div className="tb-filter-manager" role="list">
          <div
            className={`tb-filter-card${activeId === '' ? ' is-active' : ''}`}
            role="listitem"
          >
            <div className="tb-filter-card-main">
              <span className="tb-filter-card-name">{t('filterAll')}</span>
              {activeId === '' ? <span className="tb-chip tb-chip--current">{t('filterManagerActive')}</span> : null}
              <p className="tb-filter-card-rule">{t('filterManagerAllRule')}</p>
            </div>
            <div className="tb-filter-card-actions">
              <button
                type="button"
                className="tb-btn"
                disabled={busy || activeId === ''}
                onClick={() => onUse('')}
              >
                {t('filterManagerUse')}
              </button>
            </div>
          </div>

          {filters.length === 0
            ? (
                <p className="tb-hint tb-filter-manager-empty" role="listitem">{t('filterManagerEmpty')}</p>
              )
            : filters.map((filter) => {
                const active = filter.id === activeId
                return (
                  <div
                    key={filter.id}
                    className={`tb-filter-card${active ? ' is-active' : ''}`}
                    role="listitem"
                  >
                    <div className="tb-filter-card-main">
                      <span className="tb-filter-card-name">{filter.name}</span>
                      {active ? <span className="tb-chip tb-chip--current">{t('filterManagerActive')}</span> : null}
                      <p className="tb-filter-card-rule">{ruleSummary(t, filter.rule)}</p>
                      <div className="tb-filter-card-meta">
                        <span>{countText(t, countConditions(filter.rule), 'filterManagerConditions')}</span>
                        <span>{readTargetsText(t, filter)}</span>
                      </div>
                    </div>
                    <div className="tb-filter-card-actions">
                      <button
                        type="button"
                        className="tb-btn"
                        disabled={busy || active}
                        onClick={() => onUse(filter.id)}
                      >
                        {t('filterManagerUse')}
                      </button>
                      <button type="button" className="tb-btn" disabled={busy} onClick={() => onEdit(filter)}>
                        {t('filterManagerEdit')}
                      </button>
                      <button
                        type="button"
                        className={`tb-btn${confirmId === filter.id ? ' tb-btn--danger' : ''}`}
                        disabled={busy}
                        onClick={() => {
                          if (confirmId === filter.id) {
                            setConfirmId('')
                            onDelete(filter)
                          } else {
                            setConfirmId(filter.id)
                          }
                        }}
                      >
                        {confirmId === filter.id ? t('filterConfirmDelete') : t('filterManagerDelete')}
                      </button>
                    </div>
                  </div>
                )
              })}
        </div>

        <div className="tb-dialog-actions">
          <span className="tb-spacer" />
          <button type="button" className="tb-btn" onClick={onClose}>{t('filterManagerClose')}</button>
          <button type="button" className="tb-btn tb-btn--primary" disabled={busy} onClick={onCreate}>
            {t('filterNew')}
          </button>
        </div>
      </div>
    </div>
  )
}

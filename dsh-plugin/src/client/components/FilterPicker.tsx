/**
 * The Issue view's filter dropdown.
 *
 * Same panel as the task view's scope picker, because a scope and a filter are
 * the same gesture on two views: choose one entry, and the list narrows. The
 * panel is driven by value — `''` is the unfiltered list, `filter:<id>` is one
 * saved filter — and it always ends with the "new filter" entry, so an empty
 * board still shows where to start. Looking after the saved set (edit, delete,
 * and the list itself) lives behind the toolbar's More menu.
 *
 * Each entry carries its rule as one sentence: a filter name alone does not say
 * what it selects, and picking the wrong one means waiting for a read.
 *
 * @module @local/task-board/client/components/FilterPicker
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { countConditions, ruleSummary } from '../filter-labels.ts'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { IssueFilterDefinition } from '../types.ts'

/** The prefix every saved-filter value carries. */
const FILTER_PREFIX = 'filter:'

/**
 * Build the picker value for one filter.
 * @param id - the filter id.
 * @returns the option value.
 */
export function filterScopeValue(id: string): string {
  return `${FILTER_PREFIX}${id}`
}

/**
 * Read the filter id out of a picker value.
 * @param value - the picker value.
 * @returns the id, or '' when the value is not a filter.
 */
export function filterScopeId(value: string): string {
  return value.startsWith(FILTER_PREFIX) ? value.slice(FILTER_PREFIX.length) : ''
}

/**
 * One entry's second line: the rule it stands for, and how many conditions that is.
 * @param t - translate function.
 * @param filter - the filter the entry selects.
 * @returns the meta line, or '' when there is no rule to show.
 */
function pickerMeta(t: Translate, filter: IssueFilterDefinition): string {
  const rule = ruleSummary(t, filter.rule)
  if (rule === '') return ''
  const count = countConditions(filter.rule)
  const label = count === 1 ? t('filterManagerConditionOne') : format(t, t('filterManagerConditions'), { count })
  return `${label} · ${rule}`
}

/** The filter dropdown. */
export function FilterPicker({ t, value, filters, disabled, onChange, onCreate }: {
  t: Translate
  value: string
  filters: IssueFilterDefinition[]
  disabled: boolean
  onChange: (value: string) => void
  onCreate: () => void
}): ReactNode {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const selected = filters.find(filter => filterScopeValue(filter.id) === value)
  const label = selected?.name ?? t('filterAll')

  const choose = (next: string): void => {
    setOpen(false)
    onChange(next)
  }

  return (
    <div className="tb-scope">
      <button
        type="button"
        className="tb-btn tb-scope-trigger"
        aria-label={t('filterScope')}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(current => !current)}
      >
        <span className="tb-scope-value">{label}</span>
        <span className="tb-scope-caret" aria-hidden="true">▾</span>
      </button>
      {open
        ? (
            <>
              <div className="tb-menu-backdrop" role="presentation" onClick={() => setOpen(false)} />
              <div className="tb-scope-panel">
                {/* Only the choices are a listbox: "new filter" is an action,
                    not a value, so it sits outside it. */}
                <div className="tb-scope-list" role="listbox" aria-label={t('filterScope')}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={value === ''}
                    className={`tb-scope-item${value === '' ? ' is-selected' : ''}`}
                    onClick={() => choose('')}
                  >
                    <span className="tb-scope-item-name">{t('filterAll')}</span>
                  </button>
                  {filters.map((filter) => {
                    const active = filterScopeValue(filter.id) === value
                    const meta = pickerMeta(t, filter)
                    return (
                      <button
                        key={filter.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`tb-scope-item tb-scope-item--stacked${active ? ' is-selected' : ''}`}
                        onClick={() => choose(filterScopeValue(filter.id))}
                      >
                        <span className="tb-scope-item-name">{filter.name}</span>
                        {/* The summary is why the entry is understood before it
                            is picked, so its full text stays reachable when the
                            panel clips it. */}
                        {meta === '' ? null : <span className="tb-scope-item-meta" title={meta}>{meta}</span>}
                      </button>
                    )
                  })}
                </div>
                <div className="tb-scope-section">
                  <button type="button" className="tb-scope-item" onClick={() => { setOpen(false); onCreate() }}>
                    <span className="tb-scope-item-name">{`＋ ${t('filterNew')}`}</span>
                  </button>
                </div>
              </div>
            </>
          )
        : null}
    </div>
  )
}

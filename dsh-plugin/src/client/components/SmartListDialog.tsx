/**
 * The smart list editor.
 *
 * A smart list selects tasks from individual lists and from whole list groups.
 * Group sources are dynamic on the server, so the dialog only sends ids; it never
 * expands a group into its current lists. The filter block mirrors what the API
 * accepts: statuses, priorities, tags, and a due-date mode.
 *
 * @module @local/task-board/client/components/SmartListDialog
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type {
  ListGroupMeta,
  SmartListDraft,
  SmartListMeta,
  TodoListMeta,
  TodoTagMeta,
} from '../types.ts'
import { Field } from './Banner.tsx'

/** The palette the color picker offers. */
const COLORS = ['#6C5CE7', '#4F8A68', '#C08A32', '#4F6FAE', '#B65B62', '#8E44AD', '#2D9CDB', '#27AE60']

/** The date modes the API accepts. */
const DATE_MODES = ['none', 'overdue', 'today', 'tomorrow', 'this_week', 'next_7_days', 'range'] as const

/** One date-mode label key. */
function dateKey(mode: string): 'smartListDateNone' | 'smartListDateOverdue' | 'smartListDateToday'
  | 'smartListDateTomorrow' | 'smartListDateThisWeek' | 'smartListDateNext7' | 'smartListDateRange' {
  if (mode === 'overdue') return 'smartListDateOverdue'
  if (mode === 'today') return 'smartListDateToday'
  if (mode === 'tomorrow') return 'smartListDateTomorrow'
  if (mode === 'this_week') return 'smartListDateThisWeek'
  if (mode === 'next_7_days') return 'smartListDateNext7'
  if (mode === 'range') return 'smartListDateRange'
  return 'smartListDateNone'
}

/** The priority labels in API order. */
const PRIORITIES: Array<{ value: number; key: 'taskPriorityNone' | 'taskPriorityLow' | 'taskPriorityMedium' | 'taskPriorityHigh' }> = [
  { value: 0, key: 'taskPriorityNone' },
  { value: 1, key: 'taskPriorityLow' },
  { value: 3, key: 'taskPriorityMedium' },
  { value: 5, key: 'taskPriorityHigh' },
]

/** The smart list create/edit dialog. */
export function SmartListDialog({ t, lists, groups, tags, smartList, busy, error, onSave, onDelete, onClose }: {
  t: Translate
  lists: TodoListMeta[]
  groups: ListGroupMeta[]
  tags: TodoTagMeta[]
  smartList: SmartListMeta | null
  busy: boolean
  error: string | null
  onSave: (draft: SmartListDraft) => void
  onDelete: () => void
  onClose: () => void
}): ReactNode {
  const [name, setName] = useState(smartList?.name ?? '')
  const [color, setColor] = useState(smartList?.color ?? COLORS[0])
  const [sourceListIds, setSourceListIds] = useState<string[]>(smartList?.sourceListIds ?? [])
  const [sourceGroupIds, setSourceGroupIds] = useState<string[]>(smartList?.sourceGroupIds ?? [])
  const [statuses, setStatuses] = useState<string[]>(smartList?.filters.statuses ?? ['active'])
  const [priorities, setPriorities] = useState<number[]>(smartList?.filters.priorities ?? [])
  const [tagIds, setTagIds] = useState<string[]>(smartList?.filters.tagIds ?? [])
  const [dateMode, setDateMode] = useState(smartList?.filters.date?.mode ?? 'none')
  const [dateStart, setDateStart] = useState(smartList?.filters.date?.start ?? '')
  const [dateEnd, setDateEnd] = useState(smartList?.filters.date?.end ?? '')
  const [localError, setLocalError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const allLists = lists

  const toggle = <T,>(values: T[], value: T): T[] => (
    values.includes(value) ? values.filter(item => item !== value) : [...values, value]
  )
  const submit = (): void => {
    if (name.trim() === '') {
      setLocalError(t('smartListRequireName'))
      return
    }
    if (sourceListIds.length === 0 && sourceGroupIds.length === 0) {
      setLocalError(t('smartListRequireSource'))
      return
    }
    if (statuses.length === 0) {
      setLocalError(t('smartListRequireStatus'))
      return
    }
    if (dateMode === 'range' && (dateStart === '' || dateEnd === '')) {
      setLocalError(t('smartListRequireRange'))
      return
    }
    onSave({
      name: name.trim(),
      color,
      sourceListIds,
      sourceGroupIds,
      filters: {
        statuses,
        priorities,
        tagIds,
        date: dateMode === 'none'
          ? null
          : { mode: dateMode, start: dateStart === '' ? null : dateStart, end: dateEnd === '' ? null : dateEnd },
      },
    })
  }
  return (
    <div
      className="tb-dialog-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="tb-dialog tb-dialog--smart" role="dialog" aria-modal="true" aria-label={smartList === null ? t('smartListNew') : t('smartListEdit')}>
        <div className="tb-dialog-head">
          <h2 className="tb-dialog-title">{smartList === null ? t('smartListNew') : t('smartListEdit')}</h2>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('taskCancel')} onClick={onClose}>×</button>
        </div>
        <Field label={t('smartListName')}>
          <input
            className="tb-input"
            type="text"
            maxLength={100}
            value={name}
            onChange={(event) => { setName(event.target.value); setLocalError(null) }}
          />
        </Field>
        <div className="tb-smart-colors" role="group" aria-label={t('smartListColor')}>
          {COLORS.map(option => (
            <button
              key={option}
              type="button"
              className={`tb-smart-color${color.toLowerCase() === option.toLowerCase() ? ' is-selected' : ''}`}
              style={{ background: option }}
              aria-label={`${t('smartListColor')} ${option}`}
              aria-pressed={color.toLowerCase() === option.toLowerCase()}
              onClick={() => setColor(option)}
            />
          ))}
        </div>

        <div className="tb-smart-section">
          <h3 className="tb-section-title">{t('smartListSources')}</h3>
          <p className="tb-hint">{t('smartListSourceGroups')}</p>
          <div className="tb-smart-options">
            {groups.length === 0
              ? <span className="tb-hint">{t('smartListUngrouped')}</span>
              : groups.map(group => (
                  <label key={group.id} className="tb-smart-option">
                    <input
                      type="checkbox"
                      checked={sourceGroupIds.includes(group.id)}
                      onChange={() => setSourceGroupIds(current => toggle(current, group.id))}
                    />
                    <span>{group.name}</span>
                    <span className="tb-chip">{t('smartListGroupAll')}</span>
                  </label>
                ))}
          </div>
          <p className="tb-hint">{t('smartListSourceLists')}</p>
          <div className="tb-smart-options">
            {allLists.map(list => (
              <label key={list.id} className="tb-smart-option">
                <input
                  type="checkbox"
                  checked={sourceListIds.includes(list.id)}
                  onChange={() => setSourceListIds(current => toggle(current, list.id))}
                />
                <span>{list.name}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="tb-smart-section">
          <h3 className="tb-section-title">{t('smartListFilters')}</h3>
          <p className="tb-hint">{t('smartListStatuses')}</p>
          <div className="tb-smart-options">
            {(['active', 'completed'] as const).map(status => (
              <label key={status} className="tb-smart-option">
                <input
                  type="checkbox"
                  checked={statuses.includes(status)}
                  onChange={() => setStatuses(current => toggle(current, status))}
                />
                <span>{status === 'active' ? t('smartListStatusActive') : t('smartListStatusCompleted')}</span>
              </label>
            ))}
          </div>
          <p className="tb-hint">{t('smartListPriorities')}</p>
          <div className="tb-smart-options">
            {PRIORITIES.map(item => (
              <label key={item.value} className="tb-smart-option">
                <input
                  type="checkbox"
                  checked={priorities.includes(item.value)}
                  onChange={() => setPriorities(current => toggle(current, item.value))}
                />
                <span>{t(item.key)}</span>
              </label>
            ))}
          </div>
          {tags.length === 0 ? null : (
            <>
              <p className="tb-hint">{t('smartListTags')}</p>
              <div className="tb-smart-options">
                {tags.map(tag => (
                  <label key={tag.id} className="tb-smart-option">
                    <input
                      type="checkbox"
                      checked={tagIds.includes(tag.id)}
                      onChange={() => setTagIds(current => toggle(current, tag.id))}
                    />
                    <span>{tag.name}</span>
                  </label>
                ))}
              </div>
            </>
          )}
          <Field label={t('smartListDate')}>
            <select
              className="tb-select"
              value={dateMode}
              onChange={(event) => { setDateMode(event.target.value); setLocalError(null) }}
            >
              {DATE_MODES.map(mode => (
                <option key={mode} value={mode}>{t(dateKey(mode))}</option>
              ))}
            </select>
          </Field>
          {dateMode !== 'range' ? null : (
            <div className="tb-grid">
              <Field label={t('smartListDateStart')}>
                <input
                  className="tb-input"
                  type="date"
                  value={dateStart}
                  onChange={event => setDateStart(event.target.value)}
                />
              </Field>
              <Field label={t('smartListDateEnd')}>
                <input
                  className="tb-input"
                  type="date"
                  value={dateEnd}
                  onChange={event => setDateEnd(event.target.value)}
                />
              </Field>
            </div>
          )}
        </div>

        {localError !== null ? <p className="tb-dialog-error" role="alert">{localError}</p> : null}
        {error === null ? null : <p className="tb-dialog-error" role="alert">{format(t, t('smartListError'), { message: error })}</p>}
        <div className="tb-dialog-actions">
          {smartList === null
            ? null
            : (
                <button
                  type="button"
                  className={`tb-btn${confirmDelete ? ' tb-btn--danger' : ''}`}
                  disabled={busy}
                  onClick={() => {
                    if (confirmDelete) onDelete()
                    else setConfirmDelete(true)
                  }}
                >
                  {confirmDelete ? t('smartListConfirmDelete') : t('smartListDelete')}
                </button>
              )}
          <span className="tb-spacer" />
          <button type="button" className="tb-btn" onClick={onClose}>{t('taskCancel')}</button>
          <button type="button" className="tb-btn tb-btn--primary" disabled={busy} onClick={submit}>
            {busy ? t('smartListSaving') : t('smartListSave')}
          </button>
        </div>
      </div>
    </div>
  )
}

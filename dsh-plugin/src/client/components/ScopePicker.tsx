/**
 * The task board's one scope dropdown: smart lists first, then the lists.
 *
 * A smart list and a single list are two ways to narrow the same board, so they
 * share one control instead of two competing selects. The panel is a listbox the
 * page drives by value: `''` is every task, `smart:<id>` is a smart list, and
 * `list:<name>` is one AI 清单 list.
 *
 * @module @local/task-board/client/components/ScopePicker
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { Translate } from '../locales/index.ts'
import type { ListGroupMeta, SmartListMeta, TodoListMeta } from '../types.ts'

/** One selectable entry in the panel. */
interface ScopeOption {
  value: string
  label: string
}

/** The smart list half of the panel. */
const SMART_PREFIX = 'smart:'

/** The single-list half of the panel. */
const LIST_PREFIX = 'list:'

/**
 * Build the picker value for a smart list.
 * @param id - smart list id.
 * @returns the option value.
 */
export function smartScopeValue(id: string): string {
  return `${SMART_PREFIX}${id}`
}

/**
 * Build the picker value for one list.
 * @param name - list name, which is what a task's `listName` carries.
 * @returns the option value.
 */
export function listScopeValue(name: string): string {
  return `${LIST_PREFIX}${name}`
}

/** The scope dropdown. */
export function ScopePicker({ t, value, lists, groups, smartLists, disabled, onChange }: {
  t: Translate
  value: string
  lists: TodoListMeta[]
  groups: ListGroupMeta[]
  smartLists: SmartListMeta[]
  disabled: boolean
  onChange: (value: string) => void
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

  const everything: ScopeOption = { value: '', label: t('smartListAll') }
  const smartOptions: ScopeOption[] = smartLists.map(list => ({
    value: smartScopeValue(list.id),
    label: list.name,
  }))
  const byGroup = new Map(groups.map(group => [group.id, { label: group.name, options: [] as ScopeOption[] }]))
  const ungrouped = { label: t('smartListUngrouped'), options: [] as ScopeOption[] }
  for (const list of lists) {
    const group = (list.groupId == null ? undefined : byGroup.get(list.groupId)) ?? ungrouped
    group.options.push({ value: listScopeValue(list.name), label: list.name })
  }
  const sections = [
    { label: t('smartListTitle'), options: smartOptions },
    ...byGroup.values(),
    ungrouped,
  ].filter(section => section.options.length > 0)
  const selected = sections.flatMap(section => section.options).find(option => option.value === value) ?? everything

  const choose = (next: string): void => {
    setOpen(false)
    onChange(next)
  }

  const renderOption = (option: ScopeOption): ReactNode => (
    <button
      key={option.value}
      type="button"
      role="option"
      aria-selected={option.value === value}
      className={`tb-scope-item${option.value === value ? ' is-selected' : ''}`}
      onClick={() => choose(option.value)}
    >
      <span className="tb-scope-item-name">{option.label}</span>
    </button>
  )

  return (
    <div className="tb-scope">
      <button
        type="button"
        className="tb-btn tb-scope-trigger"
        aria-label={t('smartListScope')}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(current => !current)}
      >
        <span className="tb-scope-value">{selected.label}</span>
        <span className="tb-scope-caret" aria-hidden="true">▾</span>
      </button>
      {open
        ? (
            <>
              <div className="tb-menu-backdrop" role="presentation" onClick={() => setOpen(false)} />
              <div className="tb-scope-panel" role="listbox" aria-label={t('smartListScope')}>
                {renderOption(everything)}
                {sections.map(section => (
                  <div className="tb-scope-section" key={section.options[0]?.value} role="group" aria-label={section.label}>
                    <p className="tb-scope-group" aria-hidden="true">{section.label}</p>
                    {section.options.map(renderOption)}
                  </div>
                ))}
              </div>
            </>
          )
        : null}
    </div>
  )
}

/**
 * The task checklist: note-like items under a task's title.
 *
 * Two variants share one interaction model. The `card` variant keeps a single
 * header line and expands in place, so a task's notes stay readable while the
 * board is scanned. The `detail` variant is the drawer's full editor: always
 * open, with the title editable in place. The page owns the writes; this module
 * owns the expansion choice, the draft, and the focus move after adding.
 *
 * @module @local/task-board/client/components/TaskChecklist
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import { readChecklistCollapsed, rememberChecklistCollapsed } from '../preferences.ts'
import type { TaskItemSummary } from '../types.ts'

/** The API's maximum checklist title length. */
const MAX_ITEM_TITLE = 500

/** What the page binds to one task's checklist. */
export interface ChecklistBinding {
  /** True while one write for this task is in flight. */
  busy: boolean
  /** Toggle one item's completion flag. */
  onToggle: (itemId: string, done: boolean) => void
  /** Append one item; resolves false when the write failed. */
  onAdd: (title: string) => Promise<boolean>
  /** Rename one item; resolves false when the write failed. */
  onRename: (itemId: string, title: string) => Promise<boolean>
  /** Delete one item. */
  onDelete: (itemId: string) => void
}

/** One item row, shared by both variants. */
function ChecklistItem({ t, item, variant, busy, onToggle, onRename, onDelete }: {
  t: Translate
  item: TaskItemSummary
  variant: 'card' | 'detail'
  busy: boolean
  onToggle: (itemId: string, done: boolean) => void
  onRename: (itemId: string, title: string) => Promise<boolean>
  onDelete: (itemId: string) => void
}): ReactNode {
  const titleRef = useRef<HTMLInputElement>(null)
  const deleteLabel = format(t, t('taskChecklistDeleteNamed'), { title: item.title })
  const remove = (
    <button
      type="button"
      className="tb-checklist-delete"
      disabled={busy}
      aria-label={deleteLabel}
      title={deleteLabel}
      onClick={() => onDelete(item.id)}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>
  )
  const box = (
    <input
      type="checkbox"
      className="tb-checklist-box"
      checked={item.done}
      disabled={busy}
      aria-label={item.title}
      onChange={event => onToggle(item.id, event.target.checked)}
    />
  )
  if (variant === 'card') {
    return (
      <li className={`tb-checklist-item${item.done ? ' is-done' : ''}`}>
        <label className="tb-checklist-check">
          {box}
          <span className="tb-checklist-title" title={item.title}>{item.title}</span>
        </label>
        {remove}
      </li>
    )
  }
  /** Save the edited title when it changed; put the old one back on failure. */
  const commit = (input: HTMLInputElement): void => {
    const title = input.value.trim()
    if (title === '' || title === item.title) {
      input.value = item.title
      return
    }
    void onRename(item.id, title).then((ok) => {
      if (!ok && titleRef.current !== null) titleRef.current.value = item.title
    })
  }
  return (
    <li className={`tb-checklist-item tb-checklist-item--detail${item.done ? ' is-done' : ''}`}>
      {box}
      <input
        ref={titleRef}
        type="text"
        className="tb-checklist-title-input"
        aria-label={t('taskChecklistRename')}
        defaultValue={item.title}
        maxLength={MAX_ITEM_TITLE}
        disabled={busy}
        onBlur={event => commit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.currentTarget.value = item.title
            event.currentTarget.blur()
          }
        }}
      />
      {remove}
    </li>
  )
}

/** The checklist shown on one card or in one task's drawer. */
export function TaskChecklist({ t, taskId, items, variant, busy, onToggle, onAdd, onRename, onDelete }: {
  t: Translate
  taskId: string
  items: TaskItemSummary[]
  variant: 'card' | 'detail'
  busy: boolean
  onToggle: (itemId: string, done: boolean) => void
  onAdd: (title: string) => Promise<boolean>
  onRename: (itemId: string, title: string) => Promise<boolean>
  onDelete: (itemId: string) => void
}): ReactNode {
  // Only the card variant collapses. Its initial choice is expanded, unless the
  // user collapsed this exact card before; the drawer stays open.
  const [open, setOpen] = useState(() => (
    variant === 'card'
      ? items.length > 0 && !readChecklistCollapsed().includes(taskId)
      : true
  ))
  const [draft, setDraft] = useState('')
  const [focusAdd, setFocusAdd] = useState(false)
  const addRef = useRef<HTMLInputElement>(null)
  const visible = variant === 'detail' || open
  // The card stays mounted behind the drawer, so the two variants must not mint
  // the same element id for `aria-controls`.
  const listId = `tb-checklist-${variant}-${taskId}`
  const done = items.filter(item => item.done).length
  const total = items.length
  const ratio = total === 0 ? 0 : Math.round((done / total) * 100)

  // A focus request is how the header's + hands the caret to the add row; the
  // row exists only after the next render.
  useEffect(() => {
    if (!focusAdd) return
    addRef.current?.focus()
    setFocusAdd(false)
  }, [focusAdd])

  const toggleOpen = (): void => {
    const next = !open
    setOpen(next)
    rememberChecklistCollapsed(taskId, !next)
  }

  /** Open (if needed), remember it, and put the caret in the add row. */
  const openForAdd = (): void => {
    setOpen(true)
    rememberChecklistCollapsed(taskId, false)
    setFocusAdd(true)
  }

  const submitDraft = async (): Promise<void> => {
    const title = draft.trim()
    if (title === '' || busy) return
    if (!await onAdd(title)) return
    setDraft('')
    addRef.current?.focus()
  }

  if (variant === 'card' && total === 0) return null

  const progress = (
    <>
      <span className={`tb-checklist-count${total > 0 && done === total ? ' is-done' : ''}`} aria-live="polite">
        {`${done}/${total}`}
      </span>
      <span className="tb-checklist-bar" aria-hidden="true">
        <span style={{ width: `${ratio}%` }} />
      </span>
    </>
  )

  return (
    <div className={`tb-checklist tb-checklist--${variant}${visible ? ' is-open' : ''}`} data-task={taskId}>
      {variant === 'card'
        ? (
            <div className="tb-checklist-head">
              <button
                type="button"
                className="tb-checklist-toggle"
                aria-expanded={visible}
                aria-controls={visible ? listId : undefined}
                title={visible ? t('taskChecklistCollapse') : t('taskChecklistExpand')}
                onClick={toggleOpen}
              >
                <svg className="tb-checklist-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
                <span className="tb-checklist-label">{t('taskChecklist')}</span>
                {progress}
              </button>
              <button
                type="button"
                className="tb-checklist-add-icon"
                aria-label={t('taskChecklistAdd')}
                title={t('taskChecklistAdd')}
                onClick={openForAdd}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>
          )
        : (
            <div className="tb-checklist-head tb-checklist-head--detail">
              <span className="tb-checklist-label">{t('taskChecklist')}</span>
              {progress}
            </div>
          )}
      {visible
        ? (
            <div id={listId} className="tb-checklist-body" aria-busy={busy}>
              {total === 0
                ? <p className="tb-checklist-empty">{t('taskChecklistEmpty')}</p>
                : (
                    <ul className="tb-checklist-list">
                      {items.map(item => (
                        <ChecklistItem
                          key={item.id}
                          t={t}
                          item={item}
                          variant={variant}
                          busy={busy}
                          onToggle={onToggle}
                          onRename={onRename}
                          onDelete={onDelete}
                        />
                      ))}
                    </ul>
                  )}
              <form
                className="tb-checklist-add"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitDraft()
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <input
                  ref={addRef}
                  type="text"
                  className="tb-checklist-input"
                  value={draft}
                  maxLength={MAX_ITEM_TITLE}
                  placeholder={t('taskChecklistAddPlaceholder')}
                  aria-label={t('taskChecklistAdd')}
                  disabled={busy}
                  onChange={event => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    event.preventDefault()
                    if (draft !== '') {
                      setDraft('')
                      return
                    }
                    if (variant === 'card') {
                      setOpen(false)
                      rememberChecklistCollapsed(taskId, true)
                    }
                  }}
                />
              </form>
            </div>
          )
        : null}
    </div>
  )
}

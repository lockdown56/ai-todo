/**
 * The agent-run checklist: note-like items under a card's title.
 *
 * The card shows one collapsed header line with its progress, expands in place,
 * and remembers that choice per run in browser storage. Rows are editable in
 * place because an agent card has no separate detail drawer, and a run with no
 * items still offers one quiet way to start a checklist. The page owns the
 * writes; this module owns the expansion, the draft, and the caret moves.
 *
 * @module @local/task-board/client/components/Checklist
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import { readChecklistCollapsed, rememberChecklistCollapsed } from '../preferences.ts'
import type { AgentRunItem } from '../types.ts'

/** The API's maximum checklist title length. */
const MAX_ITEM_TITLE = 500

/** What the page binds to one agent run's checklist. */
export interface ChecklistBinding {
  /** True while one write for this run is in flight. */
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

/** One editable item row. */
function ChecklistItem({ t, item, busy, onToggle, onRename, onDelete }: {
  t: Translate
  item: AgentRunItem
  busy: boolean
  onToggle: (itemId: string, done: boolean) => void
  onRename: (itemId: string, title: string) => Promise<boolean>
  onDelete: (itemId: string) => void
}): ReactNode {
  const titleRef = useRef<HTMLInputElement>(null)
  const deleteLabel = format(t, t('agentChecklistDeleteNamed'), { title: item.title })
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
    <li className={`tb-checklist-item${item.done ? ' is-done' : ''}`}>
      <input
        type="checkbox"
        className="tb-checklist-box"
        checked={item.done}
        disabled={busy}
        aria-label={item.title}
        onChange={event => onToggle(item.id, event.target.checked)}
      />
      <input
        ref={titleRef}
        type="text"
        className="tb-checklist-title-input"
        aria-label={t('agentChecklistRename')}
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
    </li>
  )
}

/** The checklist under one agent card's title. */
export function Checklist({ t, cardId, items, busy, onToggle, onAdd, onRename, onDelete }: {
  t: Translate
  cardId: string
  items: AgentRunItem[]
  busy: boolean
  onToggle: (itemId: string, done: boolean) => void
  onAdd: (title: string) => Promise<boolean>
  onRename: (itemId: string, title: string) => Promise<boolean>
  onDelete: (itemId: string) => void
}): ReactNode {
  // A card with items opens by default unless the user collapsed this exact
  // run before; a run without items opens only when asked to start one.
  const [open, setOpen] = useState(() => (
    items.length > 0 && !readChecklistCollapsed().includes(cardId)
  ))
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [focusAdd, setFocusAdd] = useState(false)
  const addRef = useRef<HTMLInputElement>(null)
  const done = items.filter(item => item.done).length
  const total = items.length
  const visible = total > 0 ? open : adding
  const listId = `tb-checklist-${cardId}`
  const ratio = total === 0 ? 0 : Math.round((done / total) * 100)

  // A focus request hands the caret to the add row; the row exists only after
  // the next render.
  useEffect(() => {
    if (!focusAdd) return
    addRef.current?.focus()
    setFocusAdd(false)
  }, [focusAdd])

  const openForAdd = (): void => {
    setOpen(true)
    setAdding(true)
    rememberChecklistCollapsed(cardId, false)
    setFocusAdd(true)
  }

  const toggleOpen = (): void => {
    const next = !open
    setOpen(next)
    rememberChecklistCollapsed(cardId, !next)
  }

  const submitDraft = async (): Promise<void> => {
    const title = draft.trim()
    if (title === '' || busy) return
    if (!await onAdd(title)) return
    setDraft('')
    addRef.current?.focus()
  }

  const body = visible
    ? (
        <div id={listId} className="tb-checklist-body" aria-busy={busy}>
          {total === 0
            ? null
            : (
                <ul className="tb-checklist-list">
                  {items.map(item => (
                    <ChecklistItem
                      key={item.id}
                      t={t}
                      item={item}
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
              placeholder={t('agentChecklistAddPlaceholder')}
              aria-label={t('agentChecklistAdd')}
              disabled={busy}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                if (draft !== '') {
                  setDraft('')
                  return
                }
                if (total === 0) {
                  setAdding(false)
                  return
                }
                setOpen(false)
                rememberChecklistCollapsed(cardId, true)
              }}
            />
          </form>
        </div>
      )
    : null

  if (total === 0) {
    return (
      <div className={`tb-checklist tb-checklist--empty${adding ? ' is-open' : ''}`}>
        {adding
          ? body
          : (
              <button type="button" className="tb-checklist-trigger" onClick={openForAdd}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>{t('agentChecklistAdd')}</span>
              </button>
            )}
      </div>
    )
  }

  return (
    <div className={`tb-checklist${visible ? ' is-open' : ''}`}>
      <div className="tb-checklist-head">
        <button
          type="button"
          className="tb-checklist-toggle"
          aria-expanded={visible}
          aria-controls={visible ? listId : undefined}
          title={visible ? t('agentChecklistCollapse') : t('agentChecklistExpand')}
          onClick={toggleOpen}
        >
          <svg className="tb-checklist-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
          <span className="tb-checklist-label">{t('agentChecklist')}</span>
          <span className={`tb-checklist-count${done === total ? ' is-done' : ''}`} aria-live="polite">
            {`${done}/${total}`}
          </span>
          <span className="tb-checklist-bar" aria-hidden="true">
            <span style={{ width: `${ratio}%` }} />
          </span>
        </button>
        <button
          type="button"
          className="tb-checklist-add-icon"
          aria-label={t('agentChecklistAdd')}
          title={t('agentChecklistAdd')}
          onClick={openForAdd}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
      {visible ? body : null}
    </div>
  )
}

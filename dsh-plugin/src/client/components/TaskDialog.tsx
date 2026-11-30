/**
 * The create/edit task dialog.
 *
 * One form serves both paths: from the Issue view the source issue is shown and
 * the Host writes the source block, from the board the task is standalone. A
 * standalone task may ask the Host to create a matching GitLab issue first. The
 * dialog never touches the network itself; the page owns the request.
 *
 * @module @local/task-board/client/components/TaskDialog
 */
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import type { TaskDraft, TodoListMeta } from '../types.ts'
import { Field } from './Banner.tsx'

/** The priorities the form offers, in label order. */
const PRIORITIES = ['none', 'low', 'medium', 'high'] as const

/** One priority label. */
function priorityLabel(t: Translate, value: string): string {
  if (value === 'low') return t('taskPriorityLow')
  if (value === 'medium') return t('taskPriorityMedium')
  if (value === 'high') return t('taskPriorityHigh')
  return t('taskPriorityNone')
}

/** The task form dialog. */
export function TaskDialog({ t, mode, initial, lists, sourceLabel, existingCount, projects, busy, error, onSubmit, onClose }: {
  t: Translate
  mode: 'create' | 'edit'
  initial: TaskDraft
  lists: TodoListMeta[]
  /** The issue this task comes from, when creating from one. */
  sourceLabel: string | null
  existingCount: number
  /** GitLab projects a new issue can be created in; empty hides the option. */
  projects: string[]
  busy: boolean
  error: string | null
  onSubmit: (draft: TaskDraft) => void
  onClose: () => void
}): ReactNode {
  const titleRef = useRef<HTMLInputElement>(null)
  const [listQuery, setListQuery] = useState<{ start: number, end: number, query: string } | null>(null)
  const [listIndex, setListIndex] = useState(0)
  const [title, setTitle] = useState(initial.title)
  const [description, setDescription] = useState(initial.description)
  const [listId, setListId] = useState(initial.listId)
  const [priority, setPriority] = useState(initial.priority)
  const [dueDate, setDueDate] = useState(initial.dueDate)
  const [createIssue, setCreateIssue] = useState(initial.createIssue)
  const [issueProject, setIssueProject] = useState(initial.issueProject)
  const [localError, setLocalError] = useState<string | null>(null)
  const matchingLists = listQuery === null ? [] : lists.filter(list => list.name.toLocaleLowerCase().includes(listQuery.query.toLocaleLowerCase()))
  const chooseList = (list: TodoListMeta): void => {
    if (listQuery === null) return
    setListId(list.id)
    setTitle(title.slice(0, listQuery.start) + title.slice(listQuery.end))
    const caret = listQuery.start
    setListQuery(null)
    requestAnimationFrame(() => {
      titleRef.current?.focus()
      titleRef.current?.setSelectionRange(caret, caret)
    })
  }
  const updateListQuery = (value: string, caret: number): void => {
    const match = /(?:^|\s)#([^#]*)$/.exec(value.slice(0, caret))
    setListQuery(match === null ? null : { start: caret - match[1].length - 1, end: caret, query: match[1] })
    setListIndex(0)
  }
  const issueOption = mode === 'create' && sourceLabel === null && projects.length > 0
  const submit = (): void => {
    if (title.trim() === '') {
      setLocalError(t('taskTitleRequired'))
      return
    }
    if (issueOption && createIssue && issueProject === '') {
      setLocalError(t('taskIssueProjectRequired'))
      return
    }
    onSubmit({
      title: title.trim(),
      description,
      listId,
      priority,
      dueDate,
      dueAllDay: dueDate !== '',
      createIssue: issueOption && createIssue,
      issueProject: issueOption && createIssue ? issueProject : '',
    })
  }
  return (
    <div
      className="tb-dialog-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="tb-dialog" role="dialog" aria-modal="true" aria-label={mode === 'create' ? t('taskNewTitle') : t('taskEditTitle')}>
        <div className="tb-dialog-head">
          <h2 className="tb-dialog-title">{mode === 'create' ? t('taskNewTitle') : t('taskEditTitle')}</h2>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('taskCancel')} onClick={onClose}>×</button>
        </div>
        {sourceLabel === null ? null : (
          <p className="tb-dialog-hint">{format(t, t('taskFromIssue'), { ref: sourceLabel })}</p>
        )}
        {sourceLabel !== null && existingCount > 0
          ? <p className="tb-dialog-hint">{format(t, t('taskExistingHint'), { count: existingCount })}</p>
          : null}
        <Field label={t('taskFieldTitle')}>
          <input
            ref={titleRef}
            className="tb-input"
            type="text"
            aria-label={t('taskFieldTitle')}
            role="combobox"
            aria-autocomplete="list"
            aria-activedescendant={listQuery !== null && matchingLists.length > 0 ? `tb-task-list-option-${listIndex}` : undefined}
            aria-expanded={listQuery !== null}
            aria-controls={listQuery !== null ? 'tb-task-list-options' : undefined}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value)
              setLocalError(null)
              updateListQuery(event.target.value, event.target.selectionStart ?? event.target.value.length)
            }}
            onClick={event => updateListQuery(title, event.currentTarget.selectionStart ?? title.length)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (listQuery !== null && !event.altKey && !event.ctrlKey && !event.metaKey) {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setListQuery(null)
                  return
                }
                if (matchingLists.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter')) {
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.key === 'Enter') chooseList(matchingLists[listIndex % matchingLists.length])
                  else setListIndex((listIndex + (event.key === 'ArrowDown' ? 1 : matchingLists.length - 1)) % matchingLists.length)
                  return
                }
              }
              if (event.metaKey || event.shiftKey || event.repeat || !/^[0-3]$/.test(event.key)) return
              if (event.altKey && !event.ctrlKey) {
                event.preventDefault()
                event.stopPropagation()
                setPriority(PRIORITIES[Number(event.key)])
              } else if (event.ctrlKey && !event.altKey) {
                event.preventDefault()
                event.stopPropagation()
                if (event.key === '0') setDueDate('')
                else {
                  const date = new Date()
                  if (event.key === '2') date.setDate(date.getDate() + 1)
                  if (event.key === '3') date.setDate(date.getDate() + (((8 - date.getDay()) % 7) || 7))
                  setDueDate(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`)
                }
              }
            }}
          />
        </Field>
        <p className="tb-dialog-hint">{t('taskInputShortcuts')}</p>
        {listQuery !== null ? (
          <div id="tb-task-list-options" role="listbox" aria-label={t('taskFieldList')}>
            {matchingLists.length === 0 ? <p className="tb-dialog-hint">{t('taskListNoMatch')}</p> : matchingLists.map((list, index) => (
              <button
                key={list.id}
                type="button"
                id={`tb-task-list-option-${index}`}
                role="option"
                aria-selected={index === listIndex}
                className={`tb-btn${index === listIndex ? ' tb-btn--primary' : ''}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => chooseList(list)}
              >{list.name}</button>
            ))}
          </div>
        ) : null}
        <Field label={t('taskFieldDescription')}>
          <textarea
            className="tb-textarea"
            rows={6}
            value={description}
            placeholder={t('taskDescriptionPlaceholder')}
            onChange={event => setDescription(event.target.value)}
          />
        </Field>
        <div className="tb-grid">
          <Field label={t('taskFieldList')}>
            <select
              className="tb-select"
              value={listId}
              onChange={event => setListId(event.target.value)}
            >
              <option value="">{t('taskListDefault')}</option>
              {lists.map(list => (
                <option key={list.id} value={list.id}>{`${list.name}（${list.taskCount}）`}</option>
              ))}
            </select>
          </Field>
          <Field label={t('taskFieldPriority')}>
            <select
              className="tb-select"
              value={priority}
              onChange={event => setPriority(event.target.value)}
            >
              {PRIORITIES.map(value => (
                <option key={value} value={value}>{priorityLabel(t, value)}</option>
              ))}
            </select>
          </Field>
          <Field label={t('taskFieldDue')}>
            <input
              className="tb-input"
              type="date"
              value={dueDate}
              onChange={event => setDueDate(event.target.value)}
            />
          </Field>
        </div>
        {issueOption
          ? (
              <div className="tb-dialog-issue">
                <label className="tb-toggle">
                  <input
                    type="checkbox"
                    checked={createIssue}
                    onChange={(event) => { setCreateIssue(event.target.checked); setLocalError(null) }}
                  />
                  <span>{t('taskCreateIssue')}</span>
                </label>
                {createIssue
                  ? (
                      <Field label={t('taskIssueProject')}>
                        <select
                          className="tb-select"
                          value={issueProject}
                          onChange={(event) => { setIssueProject(event.target.value); setLocalError(null) }}
                        >
                          {projects.map(path => <option key={path} value={path}>{path}</option>)}
                        </select>
                      </Field>
                    )
                  : null}
                <p className="tb-dialog-hint">{t('taskCreateIssueHint')}</p>
              </div>
            )
          : null}
        {localError !== null ? <p className="tb-dialog-error" role="alert">{localError}</p> : null}
        {error !== null ? <p className="tb-dialog-error" role="alert">{error}</p> : null}
        <div className="tb-dialog-actions">
          <button type="button" className="tb-btn" onClick={onClose}>{t('taskCancel')}</button>
          <button type="button" className="tb-btn tb-btn--primary" disabled={busy} onClick={submit}>
            {busy ? (mode === 'create' ? t('taskCreating') : t('taskSaving')) : (mode === 'create' ? t('taskCreate') : t('taskSave'))}
          </button>
        </div>
      </div>
    </div>
  )
}

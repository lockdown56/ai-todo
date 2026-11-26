/**
 * The issue filter dialog: the only place conditions are edited.
 *
 * The rule tree is edited in place — a group shows its own operator, its
 * children, and an action bar that appends another condition or a nested group.
 * A condition is three linked controls: the field decides which operators and
 * which value input apply, so the form can never express a combination GitLab
 * could not run.
 *
 * Validation mirrors the Host's parser rather than duplicating its rules: the
 * dialog only stops the two cases a person hits while editing (an empty group, a
 * condition without a value), and every structural rejection comes back from the
 * save request with the position it applies to.
 *
 * @module @local/task-board/client/components/IssueFilterDialog
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import { fieldLabel, fixedValueLabel, isRuleGroupNode, opLabel, valueless } from '../filter-labels.ts'
import type {
  IssueFilterDefinition,
  IssueFilterDraft,
  RuleCondition,
  RuleGroup,
  RuleNode,
} from '../types.ts'
import { Field } from './Banner.tsx'

/** Most values one condition may hold, matching the Host's limit. */
const MAX_VALUES = 20

/** Most nodes a rule may hold, matching the Host's limit. */
const MAX_NODES = 20

/** Most group levels, matching the Host's limit. */
const MAX_DEPTH = 4

/** Fields the editor offers, in display order. */
const FIELDS = [
  'label', 'assignee', 'author', 'milestone', 'state',
  'due', 'updated', 'created', 'search', 'confidential', 'type', 'iids',
] as const

/** The operators each field offers. */
const OPS: Record<string, readonly string[]> = {
  label: ['has_all', 'has_any', 'has_none'],
  assignee: ['is', 'is_none', 'is_any', 'has_none'],
  author: ['is', 'has_none'],
  milestone: ['is', 'is_none', 'is_any', 'has_none'],
  state: ['is'],
  due: ['is'],
  updated: ['after', 'before'],
  created: ['after', 'before'],
  search: ['contains'],
  confidential: ['is'],
  type: ['is'],
  iids: ['has_all', 'has_none'],
}

/** Fixed value choices per field, where the accepted set is closed. */
const FIXED_VALUES: Record<string, readonly string[]> = {
  state: ['opened', 'closed'],
  due: ['0', 'any', 'today', 'tomorrow', 'overdue', 'week', 'month', 'next_month_and_previous_two_weeks'],
  confidential: ['true', 'false'],
  type: ['issue', 'incident', 'test_case', 'task'],
}

/** The filter editor dialog. */
export function IssueFilterDialog({ t, filter, scopeIsAll, projects, labelCandidates, milestoneCandidates, memberCandidates, busy, error, onSave, onDelete, onClose }: {
  t: Translate
  filter: IssueFilterDefinition | null
  /** Whether the row reads every project, which is when a filter may name its own. */
  scopeIsAll: boolean
  /** Projects the board knows about, for the read-scope picker. */
  projects: string[]
  labelCandidates: string[]
  milestoneCandidates: string[]
  memberCandidates: string[]
  busy: boolean
  error: string | null
  onSave: (draft: IssueFilterDraft) => void
  onDelete: () => void
  onClose: () => void
}): ReactNode {
  const [name, setName] = useState(filter?.name ?? '')
  const [readProjects, setReadProjects] = useState<string[]>(filter?.projects ?? [])
  const [rule, setRule] = useState<RuleGroup>(
    filter?.rule ?? { op: 'and', items: [] },
  )
  const [localError, setLocalError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  /** Replace the rule tree after one edit, keeping the form controlled. */
  const update = (change: (current: RuleGroup) => RuleGroup): void => {
    setRule(current => change(current))
    setLocalError(null)
  }

  const submit = (): void => {
    if (name.trim() === '') {
      setLocalError(t('filterNameRequired'))
      return
    }
    const problem = firstProblem(rule, 0)
    if (problem !== null) {
      setLocalError(problem)
      return
    }
    onSave({
      filterId: filter?.id,
      name: name.trim(),
      projects: readProjects,
      rule,
    })
  }

  /** Report the first editing mistake, so the user fixes one thing at a time. */
  function firstProblem(node: RuleGroup, depth: number): string | null {
    if (node.items.length === 0) return t('filterValueRequired')
    if (depth >= MAX_DEPTH) return t('filterDepthLimit')
    for (const item of node.items) {
      if (isRuleGroupNode(item)) {
        const nested = firstProblem(item, depth + 1)
        if (nested !== null) return nested
        continue
      }
      if (!valueless(item.op) && item.values.length === 0) return t('filterValueRequired')
    }
    return null
  }

  const nodeCount = countNodes(rule)
  const atNodeLimit = nodeCount >= MAX_NODES

  return (
    <div
      className="tb-dialog-backdrop"
      role="presentation"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        className="tb-dialog tb-dialog--filter"
        role="dialog"
        aria-modal="true"
        aria-label={filter === null ? t('filterNew') : t('filterEdit')}
      >
        <div className="tb-dialog-head">
          <h2 className="tb-dialog-title">{filter === null ? t('filterNew') : t('filterEdit')}</h2>
          <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('filterCancel')} onClick={onClose}>×</button>
        </div>

        <Field label={t('filterName')}>
          <input
            className="tb-input"
            type="text"
            maxLength={100}
            value={name}
            onChange={(event) => { setName(event.target.value); setLocalError(null) }}
          />
        </Field>

        {scopeIsAll && projects.length > 1
          ? (
              <Field label={t('filterProjects')}>
                <div className="tb-smart-options">
                  {projects.map(project => (
                    <label key={project} className="tb-smart-option">
                      <input
                        type="checkbox"
                        checked={readProjects.includes(project)}
                        onChange={() => setReadProjects(current => (
                          current.includes(project)
                            ? current.filter(entry => entry !== project)
                            : [...current, project]
                        ))}
                      />
                      <span>{project}</span>
                    </label>
                  ))}
                </div>
                {readProjects.length === 0
                  ? <p className="tb-hint">{t('filterProjectsDefault')}</p>
                  : null}
              </Field>
            )
          : null}

        <div className="tb-smart-section">
          <h3 className="tb-section-title">{t('filterRule')}</h3>
          <RuleEditor
            t={t}
            group={rule}
            depth={0}
            labelCandidates={labelCandidates}
            milestoneCandidates={milestoneCandidates}
            memberCandidates={memberCandidates}
            atNodeLimit={atNodeLimit}
            onChange={next => update(() => next)}
          />
        </div>

        {localError !== null ? <p className="tb-dialog-error" role="alert">{localError}</p> : null}
        {error === null ? null : (
          <p className="tb-dialog-error" role="alert">
            {format(t, t('filterSaveFailed'), { message: error })}
          </p>
        )}

        <div className="tb-dialog-actions">
          {filter === null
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
                  {confirmDelete ? t('filterConfirmDelete') : t('filterDelete')}
                </button>
              )}
          <span className="tb-spacer" />
          <button type="button" className="tb-btn" onClick={onClose}>{t('filterCancel')}</button>
          <button type="button" className="tb-btn tb-btn--primary" disabled={busy} onClick={submit}>
            {busy ? t('filterSaving') : t('filterSave')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Count the groups and conditions one rule holds. */
function countNodes(node: RuleGroup): number {
  return 1 + node.items.reduce((total, item) => total + (isRuleGroupNode(item) ? countNodes(item) : 1), 0)
}

/** One empty condition, which the dialog starts a row with. */
function newCondition(): RuleCondition {
  return { field: 'label', op: 'has_all', values: [], in: [] }
}

/**
 * Edit one group: its operator, its children, and the bar that adds to it.
 *
 * Every edit rebuilds the whole tree from the root, so a child never mutates the
 * state object its siblings read.
 * @param props - the group, its depth, and the callbacks the page owns.
 * @returns the rendered group.
 */
function RuleEditor({ t, group, depth, labelCandidates, milestoneCandidates, memberCandidates, atNodeLimit, onChange }: {
  t: Translate
  group: RuleGroup
  depth: number
  labelCandidates: string[]
  milestoneCandidates: string[]
  memberCandidates: string[]
  atNodeLimit: boolean
  onChange: (next: RuleGroup) => void
}): ReactNode {
  /** Replace one child by index. */
  const replace = (index: number, item: RuleNode): void => {
    const items = [...group.items]
    items[index] = item
    onChange({ ...group, items })
  }

  /** Remove one child by index. */
  const remove = (index: number): void => {
    onChange({ ...group, items: group.items.filter((_, position) => position !== index) })
  }

  const addCondition = (): void => {
    onChange({ ...group, items: [...group.items, newCondition()] })
  }

  const addGroup = (): void => {
    onChange({ ...group, items: [...group.items, { op: 'and', items: [newCondition()] }] })
  }

  return (
    <div className={`tb-filter-group${depth > 0 ? ' is-nested' : ''}`}>
      <div className="tb-filter-op" role="group" aria-label={t('filterRule')}>
        <button
          type="button"
          className={`tb-btn${group.op === 'and' ? ' tb-btn--primary' : ''}`}
          aria-pressed={group.op === 'and'}
          onClick={() => onChange({ ...group, op: 'and' })}
        >
          {t('filterRuleAnd')}
        </button>
        <button
          type="button"
          className={`tb-btn${group.op === 'or' ? ' tb-btn--primary' : ''}`}
          aria-pressed={group.op === 'or'}
          onClick={() => onChange({ ...group, op: 'or' })}
        >
          {t('filterRuleOr')}
        </button>
        <span className="tb-hint">
          {group.op === 'and' ? t('filterMatchAll') : t('filterMatchAny')}
        </span>
      </div>

      {group.items.map((item, index) => (isRuleGroupNode(item)
        ? (
            <div className="tb-filter-branch" key={`group-${index}`}>
              <button
                type="button"
                className="tb-btn tb-btn--ghost tb-icon-btn tb-filter-remove"
                aria-label={t('filterRemove')}
                onClick={() => remove(index)}
              >
                ✕
              </button>
              <RuleEditor
                t={t}
                group={item}
                depth={depth + 1}
                labelCandidates={labelCandidates}
                milestoneCandidates={milestoneCandidates}
                memberCandidates={memberCandidates}
                atNodeLimit={atNodeLimit}
                onChange={next => replace(index, next)}
              />
            </div>
          )
        : (
            <ConditionRow
              key={`condition-${index}`}
              t={t}
              condition={item}
              labelCandidates={labelCandidates}
              milestoneCandidates={milestoneCandidates}
              memberCandidates={memberCandidates}
              onChange={next => replace(index, next)}
              onRemove={() => remove(index)}
            />
          )))}

      <div className="tb-filter-actions">
        <button type="button" className="tb-btn" disabled={atNodeLimit} onClick={addCondition}>
          {`＋ ${t('filterAddCondition')}`}
        </button>
        <button
          type="button"
          className="tb-btn"
          disabled={atNodeLimit || depth + 1 >= MAX_DEPTH}
          title={depth + 1 >= MAX_DEPTH ? t('filterDepthLimit') : undefined}
          onClick={addGroup}
        >
          {`＋ ${t('filterAddGroup')}`}
        </button>
        {atNodeLimit ? <span className="tb-hint">{t('filterNodeLimit')}</span> : null}
      </div>
    </div>
  )
}

/**
 * One condition: the field, the operator it allows, and the value it needs.
 *
 * Changing the field resets the operator and values, because an operator that
 * belonged to the old field would be meaningless on the new one.
 * @param props - the condition and its callbacks.
 * @returns the rendered row.
 */
function ConditionRow({ t, condition, labelCandidates, milestoneCandidates, memberCandidates, onChange, onRemove }: {
  t: Translate
  condition: RuleCondition
  labelCandidates: string[]
  milestoneCandidates: string[]
  memberCandidates: string[]
  onChange: (next: RuleCondition) => void
  onRemove: () => void
}): ReactNode {
  const ops = OPS[condition.field] ?? ['is']
  const fixed = FIXED_VALUES[condition.field]

  const changeField = (field: string): void => {
    onChange({
      field,
      op: (OPS[field] ?? ['is'])[0] ?? 'is',
      values: [],
      in: field === 'search' ? ['title', 'description'] : [],
    })
  }

  const changeOp = (op: string): void => {
    onChange({ ...condition, op, values: valueless(op) ? [] : condition.values })
  }

  const setValues = (values: string[]): void => {
    onChange({ ...condition, values: values.slice(0, MAX_VALUES) })
  }

  const candidates = condition.field === 'label'
    ? labelCandidates
    : condition.field === 'milestone'
      ? milestoneCandidates
      : ['assignee', 'author'].includes(condition.field)
        ? memberCandidates
        : []

  return (
    <div className="tb-filter-row">
      <select
        className="tb-select"
        aria-label={t('filterConditionField')}
        value={condition.field}
        onChange={event => changeField(event.target.value)}
      >
        {FIELDS.map(field => (
          <option key={field} value={field}>{fieldLabel(t, field)}</option>
        ))}
      </select>
      <select
        className="tb-select"
        aria-label={t('filterConditionOp')}
        value={condition.op}
        onChange={event => changeOp(event.target.value)}
      >
        {ops.map(op => <option key={op} value={op}>{opLabel(t, op)}</option>)}
      </select>
      {valueless(condition.op)
        ? <span className="tb-hint">{opLabel(t, condition.op)}</span>
        : fixed === undefined
          ? (
              <ValueInput
                // Remounting on a field change resets the draft, so one
                // field's text cannot leak into another's value box.
                key={condition.field}
                t={t}
                field={condition.field}
                values={condition.values}
                candidates={candidates}
                multiple={condition.op !== 'is' && condition.op !== 'contains'}
                onChange={setValues}
              />
            )
          : (
              <select
                className="tb-select"
                aria-label={t('filterConditionValue')}
                value={condition.values[0] ?? ''}
                onChange={event => setValues([event.target.value])}
              >
                <option value="">{t('filterConditionValue')}</option>
                {fixed.map(value => (
                  <option key={value} value={value}>{fixedValueLabel(t, condition.field, value)}</option>
                ))}
              </select>
            )}
      {condition.field === 'search' && !valueless(condition.op)
        ? (
            <select
              className="tb-select tb-filter-where"
              aria-label={t('filterSearchTitle')}
              value={condition.in.length === 1 ? condition.in[0] : 'both'}
              onChange={(event) => {
                const where = event.target.value
                onChange({ ...condition, in: where === 'both' ? ['title', 'description'] : [where] })
              }}
            >
              <option value="both">{`${t('filterSearchTitle')} + ${t('filterSearchDescription')}`}</option>
              <option value="title">{t('filterSearchTitle')}</option>
              <option value="description">{t('filterSearchDescription')}</option>
            </select>
          )
        : null}
      <button
        type="button"
        className="tb-btn tb-btn--ghost tb-icon-btn"
        aria-label={t('filterRemove')}
        onClick={onRemove}
      >
        ✕
      </button>
    </div>
  )
}

/**
 * The value editor for a free-text field.
 *
 * A single-value condition is one input. A multi-value condition is a comma
 * separated list, which is how GitLab reads labels and how the Host sends them,
 * so what the user types is what the query carries.
 * @param props - the field, its current values, and known candidates.
 * @returns the rendered input.
 */
function ValueInput({ t, field, values, candidates, multiple, onChange }: {
  t: Translate
  field: string
  values: string[]
  candidates: string[]
  multiple: boolean
  onChange: (values: string[]) => void
}): ReactNode {
  const [draft, setDraft] = useState(values.join(', '))
  // A parent edit (an operator change clearing the values) has to reach this
  // box too; the draft is only authoritative while the user is typing.
  const joined = values.join(', ')
  const [lastJoined, setLastJoined] = useState(joined)
  if (joined !== lastJoined) {
    setLastJoined(joined)
    setDraft(joined)
  }
  const dateField = field === 'updated' || field === 'created'

  // The suggestion list is the values the board has already seen; it never
  // restricts what may be typed, because a filter may name a label the cache
  // has not carried yet.
  const listId = `tb-filter-values-${field}`

  const commit = (raw: string): void => {
    const parts = raw.split(',').map(part => part.trim()).filter(part => part !== '')
    onChange(parts)
  }

  return (
    <span className="tb-filter-value">
      <input
        className="tb-input"
        type={dateField ? 'date' : 'text'}
        list={dateField ? undefined : listId}
        value={draft}
        placeholder={multiple ? t('filterValuePlaceholderMany') : t('filterValuePlaceholder')}
        aria-label={t('filterConditionValue')}
        onChange={(event) => {
          setDraft(event.target.value)
          commit(event.target.value)
        }}
      />
      <datalist id={listId}>
        {candidates.map(candidate => <option key={candidate} value={candidate} />)}
      </datalist>
    </span>
  )
}

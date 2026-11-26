/**
 * How a filter condition reads in the interface.
 *
 * The editor and the filter manager both show the same condition, once as three
 * editable controls and once as one sentence, so the labels live here instead of
 * being spelled out twice. Nothing in this module validates — the Host does that
 * — it only turns a stored condition into words.
 *
 * @module @local/task-board/client/filter-labels
 */
import type { Translate } from './locales/index.ts'
import type { RuleCondition, RuleGroup, RuleNode } from './types.ts'

/** Whether a node is a group, which is what carries `items`. */
export function isRuleGroupNode(node: RuleNode): node is RuleGroup {
  return Array.isArray((node as RuleGroup).items)
}

/** The operator that carries no value. */
export function valueless(op: string): boolean {
  return op === 'is_none' || op === 'is_any'
}

/** The dictionary key of one operator's label. */
function opKey(op: string): 'filterOpIs' | 'filterOpIsNone' | 'filterOpIsAny' | 'filterOpHasAll'
  | 'filterOpHasAny' | 'filterOpHasNone' | 'filterOpAfter' | 'filterOpBefore' | 'filterOpContains' {
  if (op === 'is_none') return 'filterOpIsNone'
  if (op === 'is_any') return 'filterOpIsAny'
  if (op === 'has_all') return 'filterOpHasAll'
  if (op === 'has_any') return 'filterOpHasAny'
  if (op === 'has_none') return 'filterOpHasNone'
  if (op === 'after') return 'filterOpAfter'
  if (op === 'before') return 'filterOpBefore'
  if (op === 'contains') return 'filterOpContains'
  return 'filterOpIs'
}

/**
 * One operator's label.
 * @param t - translate function.
 * @param op - the stored operator.
 * @returns the label to show.
 */
export function opLabel(t: Translate, op: string): string {
  return t(opKey(op))
}

/**
 * One field's label.
 * @param t - translate function.
 * @param field - the stored field name.
 * @returns the label to show; an unknown field falls back to its raw name.
 */
export function fieldLabel(t: Translate, field: string): string {
  const keys = {
    state: 'filterFieldState',
    label: 'filterFieldLabel',
    assignee: 'filterFieldAssignee',
    author: 'filterFieldAuthor',
    milestone: 'filterFieldMilestone',
    due: 'filterFieldDue',
    updated: 'filterFieldUpdated',
    created: 'filterFieldCreated',
    search: 'filterFieldSearch',
    confidential: 'filterFieldConfidential',
    type: 'filterFieldType',
    iids: 'filterFieldIids',
  } as const
  const key = keys[field as keyof typeof keys]
  return key === undefined ? field : t(key)
}

/**
 * Turn one fixed value into its label.
 * @param t - translate function.
 * @param field - the field the value belongs to.
 * @param value - the raw value.
 * @returns the label to show.
 */
export function fixedValueLabel(t: Translate, field: string, value: string): string {
  if (field === 'state') {
    if (value === 'closed') return t('filterStateClosed')
    if (value === 'all') return t('filterStateAll')
    return t('filterStateOpened')
  }
  if (field === 'confidential') return value === 'true' ? t('filterConfidentialYes') : t('filterConfidentialNo')
  if (field === 'type') {
    if (value === 'incident') return t('filterTypeIncident')
    if (value === 'test_case') return t('filterTypeTestCase')
    if (value === 'task') return t('filterTypeTask')
    return t('filterTypeIssue')
  }
  const dueKey = {
    '0': 'filterDueNone',
    any: 'filterDueAny',
    today: 'filterDueToday',
    tomorrow: 'filterDueTomorrow',
    overdue: 'filterDueOverdue',
    week: 'filterDueWeek',
    month: 'filterDueMonth',
    next_month_and_previous_two_weeks: 'filterDueNextMonth',
  } as const
  const key = dueKey[value as keyof typeof dueKey]
  return key === undefined ? value : t(key)
}

/** Fields whose values are a closed, translated set. */
const FIXED_LABEL_FIELDS = new Set(['state', 'due', 'confidential', 'type'])

/**
 * Describe one condition as a sentence, e.g. "标签 包含全部 bug".
 * @param t - translate function.
 * @param condition - the condition to describe.
 * @returns the sentence, without a trailing period.
 */
export function conditionSummary(t: Translate, condition: RuleCondition): string {
  const field = fieldLabel(t, condition.field)
  const op = opLabel(t, condition.op)
  if (valueless(condition.op)) return `${field} ${op}`
  const values = FIXED_LABEL_FIELDS.has(condition.field)
    ? condition.values.map(value => fixedValueLabel(t, condition.field, value))
    : condition.values
  const where = condition.field === 'search' && condition.in.length === 1
    ? ` (${t(condition.in[0] === 'title' ? 'filterSearchTitle' : 'filterSearchDescription')})`
    : ''
  return `${field} ${op} ${values.join(', ')}${where}`
}

/**
 * Describe a whole rule as one line, with nested groups in parentheses.
 * @param t - translate function.
 * @param group - the rule to describe.
 * @returns the sentence, or '' for a rule with no condition yet.
 */
export function ruleSummary(t: Translate, group: RuleGroup): string {
  const joiner = ` ${t(group.op === 'and' ? 'filterJoinAnd' : 'filterJoinOr')} `
  const parts = group.items.map(item => (
    isRuleGroupNode(item) ? `(${ruleSummary(t, item)})` : conditionSummary(t, item)
  )).filter(part => part !== '')
  return parts.join(joiner)
}

/**
 * Count the conditions one rule holds, for the manager's row meta.
 * @param node - the rule, or one node of it.
 * @returns the number of conditions under the node.
 */
export function countConditions(node: RuleNode): number {
  if (!isRuleGroupNode(node)) return 1
  return node.items.reduce((total, item) => total + countConditions(item), 0)
}

/**
 * Saved issue filters: rule parsing, expansion into GitLab queries, and CRUD.
 *
 * A filter is a **rule tree** of `and` / `or` groups plus conditions. GitLab's
 * issue REST endpoints have no parameter for a disjunction — `or[...]` is
 * silently ignored — so a rule is expanded into disjunctive normal form: a set
 * of conjunctions whose results are unioned. Every conjunction is then one
 * GitLab read, and every condition inside it is a parameter that endpoint
 * really honours.
 *
 * Parsing is strict and positional: the same parser serves the row
 * configuration, the dialog's save, and the assistant's write tool, so its
 * messages have to say which condition is wrong.
 *
 * @module @local/task-board/host/issue-filters
 */
import {
  FILTER_DUE_VALUES,
  FILTER_FIELDS,
  FILTER_OPS,
  FILTER_SEARCH_IN,
  FILTER_TYPE_VALUES,
  MAX_FILTER_CLAUSES,
  MAX_FILTER_DEPTH,
  MAX_FILTER_NAME,
  MAX_FILTER_NODES,
  MAX_FILTER_READS,
  MAX_FILTER_VALUES,
  MAX_ISSUE_FILTERS,
  MIN_FILTER_SEARCH,
} from './constants.ts'
import type {
  BoardState,
  IssueCondition,
  IssueFilterClause,
  IssueFilterDefinition,
  IssueFilterRun,
  IssueFilterSaveInput,
  IssueRuleGroup,
  IssueRuleNode,
  ParsedIssueFilter,
  ProjectEntry,
  Settings,
} from './types.ts'
import { isRecord, text } from './util.ts'

/** A filter id: a slug, so it survives a URL or a tool call unchanged. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** A calendar date or an ISO-8601 instant GitLab accepts as a time bound. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** An ISO-8601 instant with an explicit zone, the form GitLab requires. */
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/

/** Operators that carry no value. */
const VALUELESS_OPS = new Set(['is_none', 'is_any'])

/** Operators whose values are whole-value alternatives rather than a set. */
const SINGLE_VALUE_OPS = new Set(['is', 'after', 'before', 'contains'])

/**
 * Whether a rule node is a group. Groups carry `items`; conditions carry
 * `field`. The stored YAML therefore needs no discriminator field.
 * @param node - the node to classify.
 * @returns true for a group.
 */
export function isRuleGroup(node: IssueRuleNode): node is IssueRuleGroup {
  return Array.isArray((node as IssueRuleGroup).items)
}

/** One empty conjunction, before any condition is merged in. */
function emptyClause(): IssueFilterClause {
  return {
    state: '',
    labels: [],
    excludeLabels: [],
    assignee: '',
    excludeAssignee: '',
    assigneeNone: false,
    assigneeAny: false,
    author: '',
    excludeAuthor: '',
    milestone: '',
    excludeMilestone: '',
    milestoneNone: false,
    milestoneAny: false,
    due: '',
    updatedAfter: '',
    updatedBefore: '',
    createdAfter: '',
    createdBefore: '',
    search: '',
    searchIn: [],
    confidential: '',
    type: '',
    iids: [],
    excludeIids: [],
  }
}

/**
 * Turn free text into a filter id.
 * @param value - candidate name or explicit id.
 * @returns a slug, or '' when nothing usable remains.
 */
export function filterSlugOf(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/**
 * Derive a stable id from a name a slug cannot express, such as Chinese text.
 *
 * The id is stored with the filter, so it has to stay the same across
 * activations: a new random id on every start would invalidate the browser's
 * remembered selection each time the row reloads.
 * @param name - the filter name.
 * @returns a slug-shaped id derived from the name's code points.
 */
function hashedId(name: string): string {
  let hash = 2166136261
  for (const character of name) {
    hash ^= character.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return `filter-${hash.toString(36)}`
}

/**
 * A canonical string for a rule, so a cache can tell which rule produced it.
 * Keys are visited in a fixed order, so two equivalent rules digest alike.
 * @param definition - the parsed filter.
 * @returns the digest.
 */
export function filterDigest(definition: IssueFilterDefinition): string {
  const node = (value: IssueRuleNode): unknown => (
    isRuleGroup(value)
      ? { g: value.op, i: value.items.map(node) }
      : { f: value.field, o: value.op, v: value.values, s: value.in }
  )
  const payload = {
    p: [...definition.projects].sort(),
    r: node(definition.rule),
  }
  return JSON.stringify(payload)
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

/** Read one node of a rule tree. */
function parseNode(raw: unknown, path: string, depth: number, budget: { nodes: number }): IssueRuleNode {
  budget.nodes += 1
  if (budget.nodes > MAX_FILTER_NODES) {
    throw new Error(`A filter rule holds at most ${MAX_FILTER_NODES} groups and conditions.`)
  }
  if (!isRecord(raw)) throw new Error(`${path} must be a group or a condition.`)
  // A group is recognized by `items`; a condition by `field`. Guessing from the
  // operator alone would accept a typo'd group as an unknown condition.
  if (raw.items !== undefined || raw.op === 'and' || raw.op === 'or') {
    if (depth >= MAX_FILTER_DEPTH) {
      throw new Error(`${path}: groups nest at most ${MAX_FILTER_DEPTH} levels deep.`)
    }
    const op = text(raw.op)
    if (op !== 'and' && op !== 'or') throw new Error(`${path}: a group's "op" must be "and" or "or".`)
    const items = Array.isArray(raw.items) ? raw.items : []
    if (items.length === 0) throw new Error(`${path}: a group needs at least one condition or group.`)
    const group: IssueRuleGroup = {
      op,
      items: items.map((item, index) => parseNode(item, `${path} > item ${index + 1}`, depth + 1, budget)),
    }
    return group
  }
  return parseCondition(raw, path)
}

/** Read one condition of a rule tree. */
function parseCondition(raw: Record<string, unknown>, path: string): IssueCondition {
  const field = text(raw.field)
  if (!(FILTER_FIELDS as readonly string[]).includes(field)) {
    throw new Error(`${path}: "${field === '' ? '(none)' : field}" is not a filterable field; use one of ${FILTER_FIELDS.join(', ')}.`)
  }
  const allowed = FILTER_OPS[field as (typeof FILTER_FIELDS)[number]]
  const op = text(raw.op)
  if (!allowed.includes(op)) {
    throw new Error(`${path}: "${field}" accepts ${allowed.join(', ')}; got "${op === '' ? '(none)' : op}".`)
  }
  const values = Array.isArray(raw.values)
    ? raw.values.map(entry => text(entry)).filter(entry => entry !== '')
    : []
  if (values.length > MAX_FILTER_VALUES) {
    throw new Error(`${path}: at most ${MAX_FILTER_VALUES} values are accepted per condition.`)
  }
  const inList = Array.isArray(raw.in)
    ? raw.in.map(entry => text(entry)).filter((entry): entry is string => (FILTER_SEARCH_IN as readonly string[]).includes(entry))
    : []
  if (field === 'search' && inList.length === 0) {
    // Empty means "search both", which is GitLab's own default.
    inList.push(...FILTER_SEARCH_IN)
  }
  if (VALUELESS_OPS.has(op)) {
    if (values.length > 0) throw new Error(`${path}: "${field}" "${op}" takes no value.`)
    return { field, op, values: [], in: [] }
  }
  if (values.length === 0) {
    throw new Error(`${path}: "${field}" "${op}" needs at least one value.`)
  }
  if (SINGLE_VALUE_OPS.has(op) && values.length > 1) {
    throw new Error(`${path}: "${field}" "${op}" takes exactly one value; split the rest into separate branches.`)
  }
  validateValues(field, op, values, inList, path)
  return { field, op, values, in: inList }
}

/** Reject a value the field cannot express, at the position that carries it. */
function validateValues(field: string, op: string, values: string[], inList: string[], path: string): void {
  const oneOf = (accepted: readonly string[], label: string): void => {
    for (const value of values) {
      if (!accepted.includes(value)) {
        throw new Error(`${path}: "${value}" is not a valid ${label}; use one of ${accepted.join(', ')}.`)
      }
    }
  }
  if (field === 'state') oneOf(['opened', 'closed', 'all'], 'issue state')
  if (field === 'confidential') oneOf(['true', 'false'], 'confidential value')
  if (field === 'due') oneOf(FILTER_DUE_VALUES, 'due-date filter')
  if (field === 'type') oneOf(FILTER_TYPE_VALUES, 'issue type')
  if (field === 'updated' || field === 'created') {
    for (const value of values) {
      if (!DATE_PATTERN.test(value) && !INSTANT_PATTERN.test(value)) {
        throw new Error(`${path}: "${value}" is not a date or an ISO-8601 instant.`)
      }
    }
  }
  if (field === 'iids') {
    for (const value of values) {
      const number = Number(value)
      if (!Number.isSafeInteger(number) || number <= 0) {
        throw new Error(`${path}: "${value}" is not an issue number (iid).`)
      }
    }
  }
  if (field === 'search') {
    const term = values[0] ?? ''
    if (Array.from(term).length < MIN_FILTER_SEARCH) {
      throw new Error(
        `${path}: a search term needs at least ${MIN_FILTER_SEARCH} characters; GitLab matches nothing shorter.`,
      )
    }
    if (op === 'contains' && inList.length === 0) {
      throw new Error(`${path}: a search needs at least one of ${FILTER_SEARCH_IN.join(', ')}.`)
    }
  }
  // GitLab reads these as comma-separated lists, so a comma inside one value
  // would silently become two values.
  if (field === 'label' || field === 'milestone') {
    for (const value of values) {
      if (value.includes(',')) {
        throw new Error(`${path}: "${value}" contains a comma, which GitLab reads as a value separator.`)
      }
    }
  }
}

/**
 * Validate one filter definition.
 * @param raw - untrusted definition.
 * @param options - the projects a filter may read, and the row's scope.
 * @returns the normalized definition.
 */
export function parseIssueFilter(
  raw: unknown,
  options: { allowedProjects: string[] | null; scope: 'all' | 'list' },
): IssueFilterDefinition {
  if (!isRecord(raw)) throw new Error('Each filter must be an object.')
  const name = text(raw.name)
  if (name === '') throw new Error('A filter needs a "name".')
  if (name.length > MAX_FILTER_NAME) {
    throw new Error(`A filter name is longer than ${MAX_FILTER_NAME} characters.`)
  }
  const explicitId = text(raw.id)
  const slug = filterSlugOf(explicitId === '' ? name : explicitId)
  const id = slug === '' ? hashedId(name) : slug
  if (!ID_PATTERN.test(id)) {
    throw new Error(`"${explicitId === '' ? name : explicitId}" does not produce a usable filter id; set "id" explicitly.`)
  }
  const projects = Array.isArray(raw.projects)
    ? raw.projects.map(entry => text(entry)).filter(entry => entry !== '')
    : []
  if (options.allowedProjects !== null) {
    for (const project of projects) {
      if (!options.allowedProjects.includes(project)) {
        throw new Error(
          options.scope === 'list'
            ? `Filter "${name}" reads "${project}", which is not a configured project.`
            : `Filter "${name}" reads "${project}", which this board has not seen yet; sync it first.`,
        )
      }
    }
  }
  if (raw.rule === undefined) throw new Error(`Filter "${name}" needs a "rule".`)
  const rule = parseNode(raw.rule, 'rule', 0, { nodes: 0 })
  if (!isRuleGroup(rule)) throw new Error('A filter rule must start with a group.')
  const definition: IssueFilterDefinition = {
    id,
    name,
    projects: [...new Set(projects)],
    rule,
  }
  // Expanding here means an over-broad rule fails while it is being saved, not
  // when a user clicks it and waits for a dozen paginated reads.
  const parsed = expandIssueFilter(definition, options.scope)
  return { ...definition, projects: parsed.definition.projects }
}

/**
 * Parse every configured filter, dropping the ones that fail.
 * @param raw - the `issueFilters` configuration value.
 * @param options - the projects a filter may read, and the row's scope.
 * @param warn - receives one diagnostic per discarded filter.
 * @returns the accepted filters, in configuration order.
 */
export function parseIssueFilters(
  raw: unknown,
  options: { allowedProjects: string[] | null; scope: 'all' | 'list' },
  warn: (message: string) => void,
): IssueFilterDefinition[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    warn('Ignoring "issueFilters": expected a list of filter definitions.')
    return []
  }
  const filters: IssueFilterDefinition[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const entry of raw) {
    let filter: IssueFilterDefinition
    try {
      filter = parseIssueFilter(entry, options)
    } catch (error) {
      warn(`Ignoring an issue filter: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (filters.length >= MAX_ISSUE_FILTERS) {
      warn(`Ignoring issue filter "${filter.name}": at most ${MAX_ISSUE_FILTERS} filters are accepted.`)
      continue
    }
    if (ids.has(filter.id)) {
      warn(`Ignoring issue filter "${filter.name}": id "${filter.id}" is already defined.`)
      continue
    }
    if (names.has(filter.name)) {
      warn(`Ignoring issue filter "${filter.name}": the name is already used.`)
      continue
    }
    ids.add(filter.id)
    names.add(filter.name)
    filters.push(filter)
  }
  return filters
}

/* ------------------------------------------------------------------ */
/* Expansion                                                           */
/* ------------------------------------------------------------------ */

/**
 * Merge one condition into a conjunction.
 * @param clause - the conjunction so far; mutated.
 * @param condition - the condition to require.
 * @param path - position of the condition, for the error message.
 * @returns false when the conjunction became unsatisfiable.
 */
function applyCondition(
  clause: IssueFilterClause,
  condition: IssueCondition,
  path: string,
): boolean {
  const [first] = condition.values
  switch (condition.field) {
    case 'state':
      return keepValue(clause, 'state', first ?? '')
    case 'confidential':
      return keepValue(clause, 'confidential', first ?? '')
    case 'type':
      return keepValue(clause, 'type', first ?? '')
    case 'due':
      return keepValue(clause, 'due', first ?? '')
    case 'search': {
      const term = first ?? ''
      // GitLab takes one `search` per request, so two searches on one AND path
      // cannot be expressed as a single read.
      if (clause.search !== '' && clause.search !== term) {
        throw new Error(
          `${path}: a filter can carry only one search term per "and" branch;`
          + ` "${clause.search}" and "${term}" cannot both apply.`,
        )
      }
      clause.search = term
      const wanted = condition.in.length === 0 ? [...FILTER_SEARCH_IN] : condition.in
      clause.searchIn = [...new Set([...clause.searchIn, ...wanted])]
      return true
    }
    case 'label': {
      if (condition.op === 'has_all') clause.labels = [...new Set([...clause.labels, ...condition.values])]
      else if (condition.op === 'has_none') {
        clause.excludeLabels = [...new Set([...clause.excludeLabels, ...condition.values])]
      }
      // `has_any` never reaches here: expandNode splits it into one branch per value.
      return true
    }
    case 'iids': {
      if (condition.op === 'has_all') clause.iids = [...new Set([...clause.iids, ...condition.values])]
      else clause.excludeIids = [...new Set([...clause.excludeIids, ...condition.values])]
      return true
    }
    case 'assignee': {
      if (condition.op === 'is_none') { clause.assigneeNone = true; return !clause.assigneeAny }
      if (condition.op === 'is_any') { clause.assigneeAny = true; return !clause.assigneeNone }
      if (condition.op === 'is') return keepValue(clause, 'assignee', first ?? '')
      return keepValue(clause, 'excludeAssignee', first ?? '')
    }
    case 'author': {
      if (condition.op === 'is') return keepValue(clause, 'author', first ?? '')
      return keepValue(clause, 'excludeAuthor', first ?? '')
    }
    case 'milestone': {
      if (condition.op === 'is_none') { clause.milestoneNone = true; return !clause.milestoneAny }
      if (condition.op === 'is_any') { clause.milestoneAny = true; return !clause.milestoneNone }
      if (condition.op === 'is') return keepValue(clause, 'milestone', first ?? '')
      return keepValue(clause, 'excludeMilestone', first ?? '')
    }
    case 'updated': {
      const slot = condition.op === 'after' ? 'updatedAfter' : 'updatedBefore'
      return keepValue(clause, slot, first ?? '')
    }
    case 'created': {
      const slot = condition.op === 'after' ? 'createdAfter' : 'createdBefore'
      return keepValue(clause, slot, first ?? '')
    }
    default:
      throw new Error(`${path}: "${condition.field}" cannot be applied to a read.`)
  }
}

/**
 * Set one single-valued slot, or report that two different values conflict.
 *
 * Two values on one dimension cannot both hold, so the caller drops the whole
 * conjunction. The exception is a *negated* dimension: GitLab keeps only the
 * last repeated `not[...]` parameter, so merging would silently widen the
 * result — `assertNoExclusionConflict` turns that into a save-time error.
 * @returns true when the slot accepted the value, false when it conflicts.
 */
function keepValue(clause: IssueFilterClause, slot: StringSlot, value: string): boolean {
  const current = clause[slot]
  if (current === '') {
    clause[slot] = value
    return true
  }
  return current === value
}

/** The single-string fields of a conjunction. */
type StringSlot = {
  [K in keyof IssueFilterClause]: IssueFilterClause[K] extends string ? K : never
}[keyof IssueFilterClause]

/** Collect the clauses one node stands for. */
function expandNode(node: IssueRuleNode): IssueFilterClause[] {
  if (!isRuleGroup(node)) {
    if (node.field === 'label' && node.op === 'has_any') {
      // A disjunction inside one condition: one branch per accepted label.
      return node.values.map((value) => {
        const clause = emptyClause()
        clause.labels = [value]
        return clause
      })
    }
    const clause = emptyClause()
    const satisfiable = applyCondition(clause, node, 'rule')
    return satisfiable ? [clause] : []
  }
  const branches = node.items.map(expandNode)
  if (node.op === 'or') return branches.flat()
  // `and`: the cartesian product of its children's alternatives, merged.
  let acc: IssueFilterClause[] = [emptyClause()]
  for (let index = 0; index < branches.length; index += 1) {
    const alternatives = branches[index] ?? []
    const next: IssueFilterClause[] = []
    for (const base of acc) {
      for (const alternative of alternatives) {
        const merged = mergeClauses(base, alternative)
        if (merged !== null) next.push(merged)
      }
    }
    acc = next
    if (acc.length === 0) return []
  }
  return acc
}

/**
 * Reject two different exclusions for one dimension on the same `and` path.
 *
 * GitLab keeps only the last repeated `not[...]` parameter, so merging them
 * would silently drop an exclusion and widen the result. Labels are exempt
 * because they travel as one comma-separated list.
 * @param left - one conjunction.
 * @param right - the other.
 */
function assertNoExclusionConflict(left: IssueFilterClause, right: IssueFilterClause): void {
  const pairs: Array<[StringSlot, string]> = [
    ['excludeAssignee', 'assignee'],
    ['excludeAuthor', 'author'],
    ['excludeMilestone', 'milestone'],
  ]
  for (const [slot, field] of pairs) {
    const a = left[slot]
    const b = right[slot]
    if (a !== '' && b !== '' && a !== b) {
      throw new Error(
        `"${field}" accepts one excluded value per "and" branch, not "${a}" and "${b}";`
        + ' put the extra exclusion in its own "or" branch.',
      )
    }
  }
}

/** Merge two conjunctions, or report that they contradict. */
function mergeClauses(left: IssueFilterClause, right: IssueFilterClause): IssueFilterClause | null {
  assertNoExclusionConflict(left, right)
  const checked = (field: string): boolean => (
    left[field as keyof IssueFilterClause] === '' || right[field as keyof IssueFilterClause] === ''
    || left[field as keyof IssueFilterClause] === right[field as keyof IssueFilterClause]
  )
  for (const field of ['state', 'confidential', 'type', 'due', 'assignee', 'author', 'milestone',
    'updatedAfter', 'updatedBefore', 'createdAfter', 'createdBefore'] as const) {
    if (!checked(field)) return null
  }
  if ((left.assigneeNone && right.assigneeAny) || (left.assigneeAny && right.assigneeNone)) return null
  if ((left.milestoneNone && right.milestoneAny) || (left.milestoneAny && right.milestoneNone)) return null
  if (left.search !== '' && right.search !== '' && left.search !== right.search) return null
  const merged: IssueFilterClause = {
    state: left.state || right.state,
    labels: [...new Set([...left.labels, ...right.labels])],
    excludeLabels: [...new Set([...left.excludeLabels, ...right.excludeLabels])],
    assignee: left.assignee || right.assignee,
    excludeAssignee: left.excludeAssignee || right.excludeAssignee,
    assigneeNone: left.assigneeNone || right.assigneeNone,
    assigneeAny: left.assigneeAny || right.assigneeAny,
    author: left.author || right.author,
    excludeAuthor: left.excludeAuthor || right.excludeAuthor,
    milestone: left.milestone || right.milestone,
    excludeMilestone: left.excludeMilestone || right.excludeMilestone,
    milestoneNone: left.milestoneNone || right.milestoneNone,
    milestoneAny: left.milestoneAny || right.milestoneAny,
    due: left.due || right.due,
    updatedAfter: left.updatedAfter || right.updatedAfter,
    updatedBefore: left.updatedBefore || right.updatedBefore,
    createdAfter: left.createdAfter || right.createdAfter,
    createdBefore: left.createdBefore || right.createdBefore,
    search: left.search || right.search,
    searchIn: [...new Set([...left.searchIn, ...right.searchIn])],
    confidential: left.confidential || right.confidential,
    type: left.type || right.type,
    iids: [...new Set([...left.iids, ...right.iids])],
    excludeIids: [...new Set([...left.excludeIids, ...right.excludeIids])],
  }
  // A label both required and excluded can never match.
  if (merged.labels.some(label => merged.excludeLabels.includes(label))) return null
  if (merged.iids.some(iid => merged.excludeIids.includes(iid))) return null
  if (merged.assignee !== '' && merged.assignee === merged.excludeAssignee) return null
  if (merged.author !== '' && merged.author === merged.excludeAuthor) return null
  if (merged.milestone !== '' && merged.milestone === merged.excludeMilestone) return null
  return merged
}

/**
 * Expand a rule into the conjunctions it stands for.
 * @param definition - the filter to expand.
 * @param scope - the row's scope, which decides the read targets.
 * @returns the parsed filter, with its clauses and digest.
 */
export function expandIssueFilter(
  definition: IssueFilterDefinition,
  scope: 'all' | 'list',
): ParsedIssueFilter {
  const clauses = expandNode(definition.rule)
  if (clauses.length === 0) {
    throw new Error(
      `Filter "${definition.name}" can never match: its conditions contradict each other.`
      + ' Remove one of the conflicting conditions, or put them in separate "or" branches.',
    )
  }
  if (clauses.length > MAX_FILTER_CLAUSES) {
    throw new Error(
      `Filter "${definition.name}" expands to ${clauses.length} GitLab reads; at most ${MAX_FILTER_CLAUSES}`
      + ' are accepted. Use fewer "or" branches or fewer "any of" labels.',
    )
  }
  const targets = readTargetNames(definition, scope)
  if (clauses.length * Math.max(1, targets) > MAX_FILTER_READS) {
    throw new Error(
      `Filter "${definition.name}" needs ${clauses.length * Math.max(1, targets)} GitLab reads;`
      + ` at most ${MAX_FILTER_READS} are accepted. Narrow it, or read fewer projects.`,
    )
  }
  const usesIids = clauses.some(clause => clause.iids.length > 0 || clause.excludeIids.length > 0)
  if (usesIids && targets !== 1) {
    throw new Error(
      `Filter "${definition.name}" filters by issue number, which is only unique inside one project;`
      + ' pick exactly one project to read, or drop the issue-number condition.',
    )
  }
  return { definition, clauses, digest: filterDigest(definition) }
}

/**
 * How many read targets one filter selects.
 * @param definition - the filter.
 * @param scope - the row's scope.
 * @returns the target count; 1 for the one global read.
 */
function readTargetNames(definition: IssueFilterDefinition, scope: 'all' | 'list'): number {
  if (definition.projects.length > 0) return definition.projects.length
  // An empty list means "whatever the row reads"; an `all` row reads one global
  // endpoint, whose count is fixed rather than derived from configuration.
  return 1
}

/**
 * The project entries one filter reads.
 * @param definition - the filter.
 * @param settings - the row's settings.
 * @returns one entry per read target; a null entry is the global read.
 */
export function readTargetsOf(
  definition: IssueFilterDefinition,
  settings: Settings,
): Array<ProjectEntry | null> {
  if (definition.projects.length > 0) {
    return definition.projects.map((path) => {
      const configured = settings.projects.find(entry => entry.path === path)
      return configured ?? { path, branch: '', workspaceId: '' }
    })
  }
  if (settings.scope === 'all') return [null]
  return settings.projects
}

/* ------------------------------------------------------------------ */
/* Query building                                                      */
/* ------------------------------------------------------------------ */

/**
 * Build the GitLab query string for one conjunction on one target.
 * @param clause - the conjunction.
 * @param options - target, resolved username, and the row's default state.
 * @returns a query fragment starting with '&', or '' when empty.
 */
export function clauseQuery(
  clause: IssueFilterClause,
  options: { project: ProjectEntry | null; username: string; defaultState: string },
): string {
  const query: string[] = []
  const push = (key: string, value: string): void => { query.push(`${key}=${encodeURIComponent(value)}`) }
  // The global endpoint defaults to `scope=created_by_me` whenever the query
  // omits it, which silently drops issues the user did not write but is
  // assigned to, watches, or searches for. Every global read therefore states
  // the scope it means; the project endpoint has no such parameter and needs
  // the resolved username instead.
  const mine = clause.assignee === 'me'
  if (options.project === null) {
    query.push(`scope=${mine ? 'assigned_to_me' : 'all'}`)
  }
  const state = clause.state === '' ? options.defaultState : clause.state
  if (state !== '' && state !== 'all') push('state', state)
  if (clause.labels.length > 0) push('labels', clause.labels.join(','))
  if (clause.excludeLabels.length > 0) push('not[labels]', clause.excludeLabels.join(','))
  if (clause.assigneeNone) push('assignee_id', 'None')
  else if (clause.assigneeAny) push('assignee_id', 'Any')
  else if (mine) {
    if (options.project !== null) push('assignee_username', options.username)
  } else if (clause.assignee !== '') push('assignee_username', clause.assignee)
  if (clause.excludeAssignee !== '') push('not[assignee_username]', clause.excludeAssignee)
  if (clause.author !== '') push('author_username', clause.author)
  if (clause.excludeAuthor !== '') push('not[author_username]', clause.excludeAuthor)
  if (clause.milestoneNone) push('milestone', 'None')
  else if (clause.milestoneAny) push('milestone', 'Any')
  else if (clause.milestone !== '') push('milestone', clause.milestone)
  if (clause.excludeMilestone !== '') push('not[milestone]', clause.excludeMilestone)
  if (clause.due !== '') push('due_date', clause.due)
  if (clause.updatedAfter !== '') push('updated_after', clause.updatedAfter)
  if (clause.updatedBefore !== '') push('updated_before', clause.updatedBefore)
  if (clause.createdAfter !== '') push('created_after', clause.createdAfter)
  if (clause.createdBefore !== '') push('created_before', clause.createdBefore)
  if (clause.search !== '') {
    push('search', clause.search)
    const both = clause.searchIn.includes('title') && clause.searchIn.includes('description')
    if (!both && clause.searchIn.length === 1) push('in', clause.searchIn[0] ?? '')
  }
  if (clause.confidential !== '') push('confidential', clause.confidential)
  if (clause.type !== '') push('issue_type', clause.type)
  for (const iid of clause.iids) query.push(`iids[]=${encodeURIComponent(iid)}`)
  for (const iid of clause.excludeIids) query.push(`not[iids][]=${encodeURIComponent(iid)}`)
  return query.length === 0 ? '' : `&${query.join('&')}`
}

/**
 * Describe one conjunction for an error message, so a failed read says which
 * part of the rule GitLab refused.
 * @param clause - the conjunction.
 * @returns a short human description.
 */
export function describeClause(clause: IssueFilterClause): string {
  const parts: string[] = []
  if (clause.labels.length > 0) parts.push(`labels ${clause.labels.join(', ')}`)
  if (clause.excludeLabels.length > 0) parts.push(`without ${clause.excludeLabels.join(', ')}`)
  if (clause.assignee === 'me') parts.push('assigned to me')
  else if (clause.assignee !== '') parts.push(`assigned to ${clause.assignee}`)
  if (clause.excludeAssignee !== '') parts.push(`not assigned to ${clause.excludeAssignee}`)
  if (clause.author !== '') parts.push(`written by ${clause.author}`)
  if (clause.milestone !== '') parts.push(`milestone ${clause.milestone}`)
  if (clause.search !== '') parts.push(`search "${clause.search}"`)
  if (clause.state !== '') parts.push(`state ${clause.state}`)
  return parts.length === 0 ? 'the filter' : parts.join(', ')
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

/** What this module needs from the plugin. */
export interface IssueFilterDeps {
  settings: () => Settings
  state: BoardState
  /** Read one conjunction set, replacing the issue cache. */
  readClauses: (
    clauses: IssueFilterClause[],
    targets: Array<ProjectEntry | null>,
  ) => Promise<{ truncated: boolean }>
  /** Re-read the unfiltered issue list. */
  readUnfiltered: () => Promise<void>
  /** Persist the saved filters; returns the settings in effect afterwards. */
  saveFilters: (next: IssueFilterDefinition[]) => Promise<IssueFilterDefinition[]>
  /** Project paths this board has seen, for validating an `all`-scope filter. */
  seenProjects: () => string[]
}

/** The filter operations the rest of the Host half calls. */
export interface IssueFilterOps {
  /** The saved filters in effect. */
  list: () => IssueFilterDefinition[]
  /** Read one saved filter and replace the issue cache with its result. */
  run: (filterId: unknown) => Promise<{ filter: IssueFilterDefinition; run: IssueFilterRun }>
  /** Read one unsaved rule once, without storing it. */
  runAdhoc: (rule: unknown, projects?: unknown) => Promise<{ run: IssueFilterRun }>
  /** Create or replace one saved filter. */
  save: (input: IssueFilterSaveInput) => Promise<IssueFilterDefinition>
  /** Delete one saved filter. */
  remove: (filterId: unknown) => Promise<void>
  /** The filter the cache came from, or null. */
  currentRun: () => IssueFilterRun | null
}

/**
 * Build the filter operations bound to this plugin instance.
 * @param deps - settings, cache, reads, and the save seam.
 * @returns the operations.
 */
export function createIssueFilterOps(deps: IssueFilterDeps): IssueFilterOps {
  const { state } = deps

  /** The projects a filter may read, per the row's scope. */
  function allowedProjects(): string[] {
    const settings = deps.settings()
    return settings.scope === 'all' ? deps.seenProjects() : settings.projects.map(entry => entry.path)
  }

  /** Parse and expand one definition against the current configuration. */
  function prepare(definition: IssueFilterDefinition): ParsedIssueFilter {
    const settings = deps.settings()
    return expandIssueFilter(definition, settings.scope)
  }

  /** Resolve one saved filter by id or name. */
  function requireFilter(filterId: unknown): IssueFilterDefinition {
    const wanted = text(filterId)
    const found = deps.settings().issueFilters.find(entry => entry.id === wanted || entry.name === wanted)
    if (found === undefined) {
      throw new Error(`No saved filter "${wanted}" on this board; reload the board and pick another one.`)
    }
    return found
  }

  /** Read the conjunctions of one filter and record which filter the cache holds. */
  async function runFilter(definition: IssueFilterDefinition): Promise<IssueFilterRun> {
    const parsed = prepare(definition)
    const targets = readTargetsOf(parsed.definition, deps.settings())
    const { truncated } = await deps.readClauses(parsed.clauses, targets)
    const run: IssueFilterRun = {
      filterId: definition.id === '' ? null : definition.id,
      name: definition.name,
      digest: parsed.digest,
      syncedAt: Date.now(),
      truncated,
    }
    state.issueFilterRun = run
    return run
  }

  return {
    list: () => deps.settings().issueFilters,

    async run(filterId) {
      const filter = requireFilter(filterId)
      const run = await runFilter(filter)
      return { filter, run }
    },

    async runAdhoc(rule, projects) {
      const definition = parseIssueFilter(
        { name: '临时规则', rule, projects },
        { allowedProjects: allowedProjects(), scope: deps.settings().scope },
      )
      const run = await runFilter({ ...definition, id: '' })
      return { run }
    },

    async save(input) {
      const settings = deps.settings()
      const existing = text(input.filterId) === '' ? undefined : requireFilter(input.filterId)
      const candidate = parseIssueFilter(
        {
          id: existing?.id ?? input.filterId,
          name: input.name === undefined ? existing?.name : input.name,
          projects: input.projects === undefined ? existing?.projects : input.projects,
          rule: input.rule === undefined ? existing?.rule : input.rule,
        },
        { allowedProjects: allowedProjects(), scope: settings.scope },
      )
      const others = settings.issueFilters.filter(entry => entry.id !== candidate.id)
      if (others.length >= MAX_ISSUE_FILTERS) {
        throw new Error(`At most ${MAX_ISSUE_FILTERS} filters can be defined.`)
      }
      if (others.some(entry => entry.name === candidate.name)) {
        throw new Error(`A filter named "${candidate.name}" already exists; pick another name.`)
      }
      // Keep the definition order stable: a replacement stays where it was.
      const next = existing === undefined
        ? [...settings.issueFilters, candidate]
        : settings.issueFilters.map(entry => (entry.id === candidate.id ? candidate : entry))
      return (await deps.saveFilters(next)).find(entry => entry.id === candidate.id) ?? candidate
    },

    async remove(filterId) {
      const filter = requireFilter(filterId)
      const next = deps.settings().issueFilters.filter(entry => entry.id !== filter.id)
      await deps.saveFilters(next)
      if (state.issueFilterRun?.filterId === filter.id) {
        state.issueFilterRun = null
        // The cached issues still belong to the deleted filter, so go back to
        // the unfiltered list rather than showing a filter that no longer exists.
        await deps.readUnfiltered()
      }
    },

    currentRun: () => state.issueFilterRun,
  }
}

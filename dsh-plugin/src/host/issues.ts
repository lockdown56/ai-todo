/**
 * GitLab reads: the issue list, one issue with its notes, and edit candidates.
 *
 * Every read caches into the process-lifetime runtime, so the page, the model
 * tools, and a later Loader restart all observe the same snapshot.
 *
 * @module @local/task-board/host/issues
 */
import { ALL_SCOPE_KEY, MAX_CANDIDATES, MAX_DESCRIPTION_BYTES, NOTES_PAGE_SIZE, PAGE_SIZE, STATES } from './constants.ts'
import type { GlabApi } from './glab.ts'
import { clauseQuery, describeClause } from './issue-filters.ts'
import { normalizeIssue, normalizeNote } from './normalize.ts'
import { projectRuntime, rememberProjects } from './runtime.ts'
import type {
  BoardState,
  CandidateRuntime,
  DetailRuntime,
  IssueFilterClause,
  IssueFilters,
  IssueSummary,
  ProjectEntry,
  ProjectRuntime,
  Settings,
} from './types.ts'
import { clipBytes, isRecord, projectId } from './util.ts'

/** What this module needs from the plugin. */
export interface IssueDeps {
  settings: () => Settings
  state: BoardState
  api: GlabApi
  /** The signed-in username, resolved on demand and cached for the process. */
  currentUsername: () => Promise<string>
}

/** The reads the rest of the Host half calls. */
export interface IssueReads {
  syncTargets: () => Array<ProjectEntry | null>
  fetchIssues: (project: ProjectEntry | null, filterQuery?: string) => Promise<{ issues: IssueSummary[]; truncated: boolean }>
  syncProject: (
    project: ProjectEntry | null,
    options?: { filterQuery?: string; commit?: boolean },
  ) => Promise<ProjectRuntime | { issues: IssueSummary[]; truncated: boolean; fetchedAt: number }>
  fetchDetail: (project: ProjectEntry, iid: number) => Promise<DetailRuntime>
  detailOf: (project: ProjectEntry, iid: number, options?: { refresh?: boolean }) => Promise<DetailRuntime>
  branchesOf: (project: ProjectEntry) => Promise<{ names: string[]; truncated: boolean }>
  candidatesOf: (project: ProjectEntry, options?: { refresh?: boolean }) => Promise<CandidateRuntime>
  /** Read one filter's conjunctions and replace the cache with their union. */
  readClauses: (
    clauses: IssueFilterClause[],
    targets: Array<ProjectEntry | null>,
  ) => Promise<{ truncated: boolean }>
}

/**
 * Build the read operations bound to this plugin instance.
 * @param deps - settings, runtime cache, glab API, and username resolution.
 * @returns the read operations.
 */
export function createIssueReads(deps: IssueDeps): IssueReads {
  const { state, api } = deps

  /** The project entries the board reads: the configured list, or one global scope. */
  function syncTargets(): Array<ProjectEntry | null> {
    const settings = deps.settings()
    if (settings.scope === 'all') return [null]
    return settings.projects
  }

  /**
   * Fetch one page set of issues. In `all` scope the query is the user's global
   * issue list, which spans every project they can see; in `list` scope it is
   * limited to the given project. Ad-hoc filters from a natural-language request
   * are forwarded to GitLab so the network read stays narrow.
   * @param project - project entry for `list` scope, null for the global read.
   * @param filterQuery - extra query string from `buildFilterQuery`.
   * @returns normalized issues.
   */
  async function fetchIssues(
    project: ProjectEntry | null,
    filterQuery = '',
  ): Promise<{ issues: IssueSummary[]; truncated: boolean }> {
    const settings = deps.settings()
    // A global read must state its `scope`: GitLab defaults to `created_by_me`
    // when the query omits it and then drops every issue the user did not
    // write. A filter carries its own scope condition, so its choice outranks
    // the board's "only mine" toggle. A project endpoint has no `scope`, and
    // its `assignee_username` rejects the `@me` placeholder, so it needs the
    // resolved username instead.
    const mine = settings.assignee === 'me'
    const filterScope = /[?&]scope=(assigned_to_me|all)(?:&|$)/.exec(filterQuery)?.[1]
    const scopeParam = filterScope ?? (mine ? 'assigned_to_me' : 'all')
    // An unfiltered board read still honors the configured state filter.
    let extra = filterQuery
    if (extra === '') {
      const defaultState = (STATES as readonly string[]).includes(settings.defaultState)
        ? settings.defaultState
        : 'opened'
      if (defaultState !== 'all') extra = `&state=${defaultState}`
    }
    // The global path states the scope once, up front; the project endpoint has
    // no such parameter and takes the resolved username instead.
    const scopedMine = filterScope === 'assigned_to_me'
    extra = extra.replace(/[?&]scope=(?:assigned_to_me|all)(?=&|$)/g, '')
    if (project !== null && (scopedMine || (mine && !filterQuery.includes('assignee_username=')))) {
      extra += `&assignee_username=${encodeURIComponent(await deps.currentUsername())}`
    }
    const path = project === null
      ? `/issues?scope=${scopeParam}&order_by=updated_at&sort=desc${extra}`
      : `/projects/${projectId(project.path)}/issues?order_by=updated_at&sort=desc${extra}`
    const result = await api.listAll(path, settings.maxIssues)
    return {
      issues: result.items.map(item => normalizeIssue(item as Record<string, unknown>)),
      truncated: result.truncated,
    }
  }

  /**
   * Sync one target, reusing an in-flight request only for an unfiltered read.
   * A filtered read (`commit: false`) previews results without replacing the
   * board's current cache, and always performs its own request.
   * @param project - configured project entry, or null for the global scope.
   * @param options - filterQuery and whether to commit the result.
   * @returns the target runtime, or a preview result.
   */
  async function syncProject(
    project: ProjectEntry | null,
    options: { filterQuery?: string; commit?: boolean } = {},
  ): Promise<ProjectRuntime | { issues: IssueSummary[]; truncated: boolean; fetchedAt: number }> {
    const settings = deps.settings()
    const filterQuery = typeof options.filterQuery === 'string' ? options.filterQuery : ''
    const commit = options.commit !== false
    if (!commit) {
      const fetched = await fetchIssues(project, filterQuery)
      return { ...fetched, fetchedAt: Date.now() }
    }
    // Two overlapping unfiltered syncs of the same target share one request.
    if (filterQuery === '') {
      const record = projectRuntime(state, project === null ? ALL_SCOPE_KEY : project.path)
      if (record.syncing !== null) return record.syncing
      const run = (async (): Promise<ProjectRuntime> => {
        try {
          const fetched = await fetchIssues(project)
          record.issues = fetched.issues
          record.truncated = fetched.truncated
          record.syncedAt = Date.now()
          record.error = null
          rememberProjects(state, fetched.issues)
          // An unfiltered read means the cache is no longer a filter's result.
          state.issueFilterRun = null
        } catch (error) {
          record.error = error instanceof Error ? error.message : String(error)
        } finally {
          record.syncing = null
        }
        return record
      })()
      record.syncing = run
      return run
    }
    // A filtered read that commits replaces the cached list, so the page shows
    // the same issues the assistant just asked for.
    const record = projectRuntime(state, project === null ? ALL_SCOPE_KEY : project.path)
    try {
      const fetched = await fetchIssues(project, filterQuery)
      record.issues = fetched.issues
      record.truncated = fetched.truncated
      record.syncedAt = Date.now()
      record.error = null
      rememberProjects(state, fetched.issues)
      state.issueFilterRun = null
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error)
      throw error
    }
    return record
  }

  /**
   * Read one filter's conjunctions and replace the issue cache with their union.
   *
   * Every conjunction is one GitLab read per target, because the REST API has no
   * parameter for a disjunction. The reads run concurrently; any failure aborts
   * the whole filter and leaves the previous cache untouched, so a half result
   * can never be mistaken for the full one.
   * @param clauses - the conjunctions to read.
   * @param targets - the projects to read, or one null for the global endpoint.
   * @returns whether any read was truncated.
   */
  async function readClauses(
    clauses: IssueFilterClause[],
    targets: Array<ProjectEntry | null>,
  ): Promise<{ truncated: boolean }> {
    const settings = deps.settings()
    const reads: Array<{ key: string; project: ProjectEntry | null; clause: IssueFilterClause }> = []
    for (const target of targets) {
      for (const clause of clauses) {
        reads.push({ key: target === null ? ALL_SCOPE_KEY : target.path, project: target, clause })
      }
    }
    // The project endpoint needs the resolved username for "assigned to me";
    // resolve it once, and only when some read actually needs it.
    const needsUsername = reads.some(read => read.project !== null && read.clause.assignee === 'me')
    const username = needsUsername ? await deps.currentUsername() : ''
    const defaultState = (STATES as readonly string[]).includes(settings.defaultState)
      ? settings.defaultState
      : 'opened'
    const results = await Promise.all(reads.map(async (read) => {
      const extra = clauseQuery(read.clause, {
        project: read.project,
        username,
        defaultState,
      })
      const path = read.project === null
        ? `/issues?order_by=updated_at&sort=desc${extra}`
        : `/projects/${projectId(read.project.path)}/issues?order_by=updated_at&sort=desc${extra}`
      try {
        const page = await api.listAll(path, settings.maxIssues)
        return {
          key: read.key,
          issues: page.items.map(item => normalizeIssue(item as Record<string, unknown>)),
          truncated: page.truncated,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`${describeClause(read.clause)} could not be read: ${message}`)
      }
    }))
    // Group the union per target, dedupe, and cap it, before touching the cache.
    const byKey = new Map<string, { issues: Map<string, IssueSummary>; truncated: boolean }>()
    for (const key of new Set(reads.map(read => read.key))) {
      byKey.set(key, { issues: new Map(), truncated: false })
    }
    for (const result of results) {
      const bucket = byKey.get(result.key)
      if (bucket === undefined) continue
      bucket.truncated = bucket.truncated || result.truncated
      for (const issue of result.issues) bucket.issues.set(`${issue.project}#${issue.iid}`, issue)
    }
    let truncated = false
    const next = new Map<string, { issues: IssueSummary[]; truncated: boolean }>()
    for (const [key, bucket] of byKey) {
      const ordered = [...bucket.issues.values()].sort(
        (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
      )
      const kept = ordered.slice(0, settings.maxIssues)
      const capped = bucket.truncated || kept.length < ordered.length
      if (capped) truncated = true
      next.set(key, { issues: kept, truncated: capped })
    }
    // Replace every record: a target this filter did not read must not keep
    // showing issues from the previous filter.
    for (const key of [...state.projects.keys()]) {
      const entry = next.get(key)
      const record = state.projects.get(key)
      if (record === undefined) continue
      record.issues = entry?.issues ?? []
      record.truncated = entry?.truncated ?? false
      record.syncedAt = entry === undefined ? record.syncedAt : Date.now()
      record.error = null
    }
    for (const [key, entry] of next) {
      if (state.projects.has(key)) continue
      const record = projectRuntime(state, key)
      record.issues = entry.issues
      record.truncated = entry.truncated
      record.syncedAt = Date.now()
      record.error = null
    }
    rememberProjects(state, results.flatMap(result => result.issues))
    return { truncated }
  }

  /** Read one issue with its recent notes. */
  async function fetchDetail(project: ProjectEntry, iid: number): Promise<DetailRuntime> {
    const base = `/projects/${projectId(project.path)}/issues/${iid}`
    const raw = await api.get(base)
    if (!isRecord(raw)) {
      throw new Error('GitLab returned an unexpected payload for the issue.')
    }
    const issue = normalizeIssue(raw)
    const description = typeof raw.description === 'string' ? raw.description : ''
    const clipped = clipBytes(description, MAX_DESCRIPTION_BYTES)
    const notesRaw = await api.get(`${base}/notes?sort=desc&order_by=created_at&per_page=${NOTES_PAGE_SIZE}`)
    const notes = Array.isArray(notesRaw)
      ? notesRaw.map(note => normalizeNote(note as Record<string, unknown>)).reverse()
      : []
    return {
      issue: { ...issue, description: clipped.text },
      descriptionTruncated: clipped.truncated,
      notes,
      notesTruncated: Array.isArray(notesRaw) && notesRaw.length >= NOTES_PAGE_SIZE,
      fetchedAt: Date.now(),
    }
  }

  /** Read the detail cache, fetching when absent or stale. */
  async function detailOf(
    project: ProjectEntry,
    iid: number,
    { refresh = false }: { refresh?: boolean } = {},
  ): Promise<DetailRuntime> {
    const key = `${project.path}#${iid}`
    const cached = state.details.get(key)
    if (!refresh && cached !== undefined) return cached
    const detail = await fetchDetail(project, iid)
    state.details.set(key, detail)
    return detail
  }

  async function branchesOf(project: ProjectEntry): Promise<{ names: string[]; truncated: boolean }> {
    const { items, truncated } = await api.listAll(
      `/projects/${projectId(project.path)}/repository/branches`,
      MAX_CANDIDATES,
    )
    const names = items.flatMap(item => isRecord(item) && typeof item.name === 'string' && item.name !== ''
      ? [item.name]
      : [])
    return { names: [...new Set(names)], truncated }
  }

  /** Read the label, milestone, and member candidates of one project. */
  async function candidatesOf(
    project: ProjectEntry,
    { refresh = false }: { refresh?: boolean } = {},
  ): Promise<CandidateRuntime> {
    const cached = state.candidates.get(project.path)
    if (!refresh && cached !== undefined) return cached
    const base = `/projects/${projectId(project.path)}`
    const [labels, milestones, members] = await Promise.all([
      api.get(`${base}/labels?per_page=${PAGE_SIZE}`),
      api.get(`${base}/milestones?per_page=${PAGE_SIZE}`),
      api.get(`${base}/members/all?per_page=${PAGE_SIZE}`),
    ])
    const toList = (value: unknown): Record<string, unknown>[] => (
      Array.isArray(value) ? value.slice(0, MAX_CANDIDATES) as Record<string, unknown>[] : []
    )
    const asText = (value: unknown, fallback = ''): string => (
      typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
    )
    const value: CandidateRuntime = {
      labels: toList(labels).map(raw => ({
        name: asText(raw.name),
        color: asText(raw.color),
      })).filter(label => label.name !== ''),
      milestones: toList(milestones).map(raw => ({
        id: Number(raw.id) || 0,
        title: asText(raw.title),
        state: asText(raw.state, 'active'),
      })).filter(milestone => milestone.id !== 0 && milestone.title !== ''),
      members: toList(members).map(raw => ({
        id: Number(raw.id) || 0,
        username: asText(raw.username),
        name: asText(raw.name),
      })).filter(member => member.username !== ''),
      fetchedAt: Date.now(),
    }
    state.candidates.set(project.path, value)
    return value
  }

  return {
    syncTargets,
    fetchIssues,
    syncProject,
    fetchDetail,
    detailOf,
    branchesOf,
    candidatesOf,
    readClauses,
  }
}

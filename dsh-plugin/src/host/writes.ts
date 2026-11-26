/**
 * GitLab writes: one create, one edit, and one comment.
 *
 * An edit validates every field before sending anything, so a rejected request
 * never half-applies. The response is merged straight back into the runtime
 * caches, which keeps the page and the model tools reading the same issue.
 *
 * @module @local/task-board/host/writes
 */
import { ALL_SCOPE_KEY, MAX_DESCRIPTION_BYTES, MAX_TEXT_LENGTH, MAX_TITLE_LENGTH } from './constants.ts'
import type { GlabApi } from './glab.ts'
import type { IssueReads } from './issues.ts'
import { labelOf, normalizeIssue, normalizeNote, personOf } from './normalize.ts'
import { projectRuntime, rememberProjects, withWriteLock } from './runtime.ts'
import type {
  BoardState,
  CommentInput,
  CreateIssueInput,
  IssueSummary,
  ProjectEntry,
  Settings,
  UpdateInput,
} from './types.ts'
import { clipBytes, isRecord, issueKey, parseIid, text } from './util.ts'

/** What this module needs from the plugin. */
export interface WriteDeps {
  settings: () => Settings
  state: BoardState
  api: GlabApi
  reads: IssueReads
  /** Resolve one project path to the entry the board works with. */
  requireProject: (path: unknown) => ProjectEntry
}

/** The writes the rest of the Host half calls. */
export interface IssueWrites {
  createIssue: (input: CreateIssueInput) => Promise<{ issue: IssueSummary }>
  updateIssue: (input: UpdateInput) => Promise<{ issue: IssueSummary; changed: string[] }>
  commentIssue: (input: CommentInput) => Promise<{ note: ReturnType<typeof normalizeNote>; url: string }>
}

/**
 * Build the write operations bound to this plugin instance.
 * @param deps - settings, runtime cache, glab API, reads, and project resolution.
 * @returns the write operations.
 */
export function createIssueWrites(deps: WriteDeps): IssueWrites {
  const { state, api, reads } = deps

  /**
   * Merge one written issue back into the cached list and detail.
   * In `all` scope every issue shares one record; the project only decides
   * which project-scoped caches (candidates) apply.
   * @param project - the project the issue belongs to.
   * @param raw - GitLab's issue payload.
   * @param options - `insert` adds the issue to a list that never synced.
   */
  function absorbIssue(
    project: ProjectEntry,
    raw: Record<string, unknown>,
    options: { insert?: boolean } = {},
  ): IssueSummary {
    const settings = deps.settings()
    const issue = normalizeIssue(raw)
    const record = projectRuntime(state, settings.scope === 'all' ? ALL_SCOPE_KEY : project.path)
    const index = record.issues.findIndex(entry => (
      entry.iid === issue.iid && (settings.scope === 'all' || entry.project === issue.project)
    ))
    if (index >= 0) {
      const merged = [...record.issues]
      merged[index] = issue
      record.issues = merged
    } else if (options.insert ?? record.syncedAt !== null) {
      record.issues = [issue, ...record.issues]
    }
    const key = issueKey(issue.project === '' ? project.path : issue.project, issue.iid)
    const cached = state.details.get(key)
    if (cached !== undefined) {
      const description = typeof raw.description === 'string' ? raw.description : cached.issue.description
      const clipped = clipBytes(description, MAX_DESCRIPTION_BYTES)
      state.details.set(key, {
        ...cached,
        issue: { ...issue, description: clipped.text },
        descriptionTruncated: clipped.truncated,
        fetchedAt: Date.now(),
      })
    }
    return issue
  }

  /**
   * Create one issue in a project.
   * @param input - project, title, and optional description.
   * @returns the created issue.
   */
  async function createIssue(input: CreateIssueInput): Promise<{ issue: IssueSummary }> {
    const project = deps.requireProject(input.project)
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (title === '') throw new Error('An issue needs a non-empty title.')
    if (title.length > MAX_TITLE_LENGTH) throw new Error(`A title cannot exceed ${MAX_TITLE_LENGTH} characters.`)
    const body: Record<string, unknown> = { title }
    if (input.description !== undefined) {
      if (typeof input.description !== 'string') throw new Error('The description must be text.')
      if (input.description.length > MAX_TEXT_LENGTH) {
        throw new Error(`A description cannot exceed ${MAX_TEXT_LENGTH} characters.`)
      }
      body.description = input.description
    }
    const raw = await api.write(
      'POST',
      `/projects/${encodeURIComponent(project.path)}/issues`,
      body,
    )
    // The issue exists now, so it belongs in the list even if that list has
    // never been synced: the user just made it, and the page should show it.
    const issue = absorbIssue(project, isRecord(raw) ? raw : {}, { insert: true })
    rememberProjects(state, [issue])
    return { issue }
  }

  /**
   * Apply one edit to an issue.
   * @param input - project, iid, and the fields to change.
   * @returns the updated issue and which fields changed.
   */
  async function updateIssue(input: UpdateInput): Promise<{ issue: IssueSummary; changed: string[] }> {
    const project = deps.requireProject(input.project)
    const iid = parseIid(input.iid)
    const patch = isRecord(input.patch) ? input.patch : {}
    const body: Record<string, unknown> = {}
    const changed: string[] = []

    if (patch.title !== undefined) {
      const title = typeof patch.title === 'string' ? patch.title.trim() : ''
      if (title === '') throw new Error('An issue needs a non-empty title.')
      if (title.length > MAX_TITLE_LENGTH) throw new Error(`A title cannot exceed ${MAX_TITLE_LENGTH} characters.`)
      body.title = title
      changed.push('title')
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== 'string') throw new Error('The description must be text.')
      if (patch.description.length > MAX_TEXT_LENGTH) {
        throw new Error(`A description cannot exceed ${MAX_TEXT_LENGTH} characters.`)
      }
      body.description = patch.description
      changed.push('description')
    }
    if (patch.addLabels !== undefined || patch.removeLabels !== undefined) {
      const list = (value: unknown): string[] => (
        Array.isArray(value) ? value.map(labelOf).filter(label => label !== '') : []
      )
      const add = list(patch.addLabels)
      const remove = list(patch.removeLabels)
      if (add.length === 0 && remove.length === 0) throw new Error('Name at least one label to add or remove.')
      const labelNames = new Set((await reads.candidatesOf(project)).labels.map(label => label.name))
      for (const label of [...add, ...remove]) {
        if (!labelNames.has(label)) throw new Error(`Unknown label "${label}".`)
      }
      if (add.length > 0) body.add_labels = add
      if (remove.length > 0) body.remove_labels = remove
      changed.push('labels')
    }
    if (patch.assigneeIds !== undefined) {
      const ids = Array.isArray(patch.assigneeIds) ? patch.assigneeIds.map(Number) : []
      if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Assignees must be positive user ids.')
      body.assignee_ids = ids
      changed.push('assignees')
    }
    if (patch.milestoneId !== undefined) {
      const id = Number(patch.milestoneId)
      if (!Number.isSafeInteger(id) || id < 0) throw new Error('A milestone id must be zero (none) or a positive id.')
      body.milestone_id = id
      changed.push('milestone')
    }
    if (patch.stateEvent !== undefined) {
      if (patch.stateEvent !== 'close' && patch.stateEvent !== 'reopen') {
        throw new Error('Only "close" and "reopen" change an issue state.')
      }
      body.state_event = patch.stateEvent
      changed.push('state')
    }
    if (changed.length === 0) throw new Error('Nothing to update.')

    const key = issueKey(project.path, iid)
    return withWriteLock(state, key, async () => {
      const raw = await api.write(
        'PUT',
        `/projects/${encodeURIComponent(project.path)}/issues/${iid}`,
        body,
      )
      const issue = absorbIssue(project, isRecord(raw) ? raw : {})
      return { issue, changed }
    })
  }

  /** Append one comment to an issue. */
  async function commentIssue(input: CommentInput): Promise<{ note: ReturnType<typeof normalizeNote>; url: string }> {
    const project = deps.requireProject(input.project)
    const iid = parseIid(input.iid)
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    if (body === '') throw new Error('Write a comment before posting.')
    if (body.length > MAX_TEXT_LENGTH) throw new Error(`A comment cannot exceed ${MAX_TEXT_LENGTH} characters.`)
    const key = issueKey(project.path, iid)
    return withWriteLock(state, key, async () => {
      const raw = await api.write(
        'POST',
        `/projects/${encodeURIComponent(project.path)}/issues/${iid}/notes`,
        { body },
      )
      state.details.delete(key)
      const record = isRecord(raw) ? raw : {}
      return { note: normalizeNote(record), url: text(record.web_url) }
    })
  }

  return { createIssue, updateIssue, commentIssue }
}

/** Re-exported for callers that need to read a person off a raw payload. */
export { personOf }

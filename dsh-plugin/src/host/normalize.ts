/**
 * Map GitLab's JSON onto the shapes the board renders.
 *
 * GitLab is untrusted input here: every field is read defensively and every
 * list is bounded or clipped, so one malformed issue cannot break a sync.
 *
 * @module @local/task-board/host/normalize
 */
import {
  MAX_LIST_DESCRIPTION,
  MAX_NOTE_BYTES,
} from './constants.ts'
import type { GitLabJson, IssueNote, IssueSummary, Person } from './types.ts'
import { clipBytes, text } from './util.ts'

/**
 * Derive the project path of one issue. Every GitLab issue carries its
 * `references.full` as `group/project#iid`, and the web URL repeats it, so a
 * global read can still attribute each row to its project.
 * @param raw - GitLab issue object.
 * @returns the project path, or '' when neither field is usable.
 */
export function projectOf(raw: GitLabJson): string {
  const reference = raw.references
  if (reference !== null && typeof reference === 'object') {
    const full = text((reference as GitLabJson).full)
    const hash = full.lastIndexOf('#')
    if (hash > 0) return full.slice(0, hash)
  }
  const url = text(raw.web_url)
  const match = /^https?:\/\/[^/]+\/(.+?)\/-\//.exec(url)
  return match === null ? '' : match[1] ?? ''
}

/** Pick a person down to the fields the board shows. */
export function personOf(raw: unknown): Person | null {
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as GitLabJson
  const username = text(record.username)
  if (username === '') return null
  return { username, name: text(record.name, username) }
}

/** Normalize one GitLab label, which is either a name or an object. */
export function labelOf(raw: unknown): string {
  if (typeof raw === 'string') return text(raw)
  if (raw !== null && typeof raw === 'object') return text((raw as GitLabJson).name)
  return ''
}

/**
 * Normalize one issue. The GitLab list endpoint already carries a description;
 * a short form is kept here for local filtering, while the detail read still
 * supplies the complete text for display.
 * @param raw - GitLab issue object.
 * @returns normalized summary.
 */
export function normalizeIssue(raw: GitLabJson): IssueSummary {
  const labels = Array.isArray(raw.labels)
    ? raw.labels.map(labelOf).filter(label => label !== '')
    : []
  const assignees = Array.isArray(raw.assignees)
    ? raw.assignees.map(personOf).filter((person): person is Person => person !== null)
    : []
  const milestone = raw.milestone !== null && typeof raw.milestone === 'object'
    ? text((raw.milestone as GitLabJson).title)
    : ''
  const description = typeof raw.description === 'string'
    ? raw.description.slice(0, MAX_LIST_DESCRIPTION)
    : ''
  return {
    project: projectOf(raw),
    iid: Number(raw.iid) || 0,
    title: text(raw.title, `#${String(raw.iid ?? '?')}`),
    state: text(raw.state, 'opened'),
    description,
    labels,
    milestone: milestone === '' ? null : milestone,
    assignees,
    author: personOf(raw.author),
    createdAt: text(raw.created_at),
    updatedAt: text(raw.updated_at),
    webUrl: text(raw.web_url),
    userNotesCount: Number(raw.user_notes_count) || 0,
    weight: typeof raw.weight === 'number' ? raw.weight : null,
    dueDate: text(raw.due_date) || null,
    confidential: raw.confidential === true,
  }
}

/**
 * Normalize a GitLab note down to what the detail panel renders.
 * @param raw - GitLab note object.
 * @returns normalized note.
 */
export function normalizeNote(raw: GitLabJson): IssueNote {
  const body = typeof raw.body === 'string' ? raw.body : ''
  const clipped = clipBytes(body, MAX_NOTE_BYTES)
  return {
    id: Number(raw.id) || 0,
    body: clipped.text,
    truncated: clipped.truncated,
    author: personOf(raw.author),
    createdAt: text(raw.created_at),
    system: raw.system === true,
  }
}

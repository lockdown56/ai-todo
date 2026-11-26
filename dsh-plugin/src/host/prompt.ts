/**
 * Prompt rendering and the branch a prompt should name.
 *
 * The template is row configuration; unknown placeholders stay verbatim so a
 * typo in a custom template is visible instead of silently disappearing.
 *
 * @module @local/task-board/host/prompt
 */
import type { GlabApi } from './glab.ts'
import type { IssueReads } from './issues.ts'
import type { BoardState, IssueSummary, PromptInput, PromptResult, ProjectEntry, Settings } from './types.ts'
import { parseIid, projectId, text } from './util.ts'

/**
 * Built-in template used when the row does not configure one. It names only the
 * project: the assignee, the issue URL, and the branch stay out of the text so a
 * prompt can leave this machine without carrying people's names or the internal
 * host. The `assignees`, `url`, and `branch` placeholders still exist for a
 * custom template.
 */
export const DEFAULT_TEMPLATE = [
  '请在项目 {{projectName}} 上处理下面这个 GitLab issue。',
  '',
  '## 任务',
  '{{title}}',
  '',
  '## 上下文',
  '- Issue: {{reference}}',
  '- 状态: {{state}}',
  '- 里程碑: {{milestone}}',
  '- 标签: {{labels}}',
  '',
  '## 描述',
  '{{description}}',
  '',
  '## 要求',
  '{{prompt}}',
].join('\n')

/** Values that stand in for an absent field. */
const EMPTY_FIELD = '（无）'
const EMPTY_BRANCH = '（未指定分支）'

/** A body line that names a person: the prompt leaves it out. */
const ASSIGNEE_LINE = /^\s*(?:[-*+>]\s*)?(?:负责人|指派人|指派给|assignees?|assigned to)\s*[:：]/i

/**
 * Strip the assignee lines an issue body often carries at its end, so the
 * prompt does not name people, and collapse the blank lines removal leaves.
 * @param body - issue description.
 * @returns the description without assignee lines.
 */
export function redactDescription(body: string): string {
  return body
    .split('\n')
    .filter(line => !ASSIGNEE_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Render one prompt from a template. Unknown placeholders stay verbatim so a
 * typo in a custom template is visible instead of silently disappearing.
 * @param template - template text.
 * @param values - placeholder values by name.
 * @returns rendered prompt.
 */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] ?? match : match
  ))
}

/**
 * Build the prompt and the context object for one issue.
 * @param input - prompt inputs.
 * @returns prompt text and the context JSON the page copies.
 */
export function buildPrompt({ template, project, branch, issue, description, extra }: {
  template: string
  project: string
  branch: string
  issue: IssueSummary
  description: string
  extra: string
}): PromptResult {
  const labels = issue.labels.length > 0 ? issue.labels.join(', ') : EMPTY_FIELD
  const assignees = issue.assignees.length > 0
    ? issue.assignees.map(person => person.name).join(', ')
    : EMPTY_FIELD
  const reference = issue.webUrl !== ''
    ? `#${issue.iid}`
    : `${project}#${issue.iid}`
  const body = redactDescription(description)
  const projectName = project.split('/').filter(part => part !== '').pop() ?? project
  const values: Record<string, string> = {
    project,
    projectName,
    branch: branch === '' ? EMPTY_BRANCH : branch,
    iid: String(issue.iid),
    title: issue.title,
    reference,
    url: issue.webUrl === '' ? EMPTY_FIELD : issue.webUrl,
    state: issue.state,
    milestone: issue.milestone === null ? EMPTY_FIELD : issue.milestone,
    labels,
    assignees,
    description: body === '' ? EMPTY_FIELD : body,
    prompt: extra.trim() === '' ? EMPTY_FIELD : extra.trim(),
  }
  return {
    prompt: renderTemplate(template === '' ? DEFAULT_TEMPLATE : template, values),
    context: {
      project,
      branch,
      issue: issue.webUrl === '' ? `${project}#${issue.iid}` : issue.webUrl,
      prompt: extra,
    },
  }
}

/** What this module needs from the plugin. */
export interface PromptDeps {
  settings: () => Settings
  state: BoardState
  api: GlabApi
  reads: IssueReads
  requireProject: (path: unknown) => ProjectEntry
}

/**
 * The branch a prompt should name for one project. An explicit request wins,
 * then the configured entry, then the repository's own default branch, which
 * keeps a prompt usable for a project the board was never configured with.
 */
async function branchFor(
  deps: PromptDeps,
  project: ProjectEntry,
  requested: unknown,
): Promise<string> {
  if (typeof requested === 'string' && requested.trim() !== '') return requested.trim()
  if (project.branch !== '') return project.branch
  const cached = deps.state.defaultBranches.get(project.path)
  if (cached !== undefined) return cached
  try {
    const repository = await deps.api.get(`/projects/${projectId(project.path)}`)
    const value = repository !== null && typeof repository === 'object'
      ? text((repository as Record<string, unknown>).default_branch)
      : ''
    if (value !== '') {
      deps.state.defaultBranches.set(project.path, value)
      return value
    }
  } catch {
    // A default branch is a nicety: fall back to the explicit placeholder.
  }
  return ''
}

/**
 * Build the prompt result for one issue.
 * @param deps - settings, cache, glab API, reads, and project resolution.
 * @param input - project, iid, branch, and extra instructions.
 * @returns the prompt plus the issue it was built from.
 */
export async function promptFor(
  deps: PromptDeps,
  input: PromptInput,
): Promise<PromptResult & { issue: IssueSummary }> {
  const project = deps.requireProject(input.project)
  const iid = parseIid(input.iid)
  const detail = await deps.reads.detailOf(project, iid)
  const branch = await branchFor(deps, project, input.branch)
  const extra = typeof input.extra === 'string' ? input.extra : ''
  return {
    ...buildPrompt({
      template: deps.settings().template,
      project: project.path,
      branch,
      issue: detail.issue,
      description: detail.issue.description,
      extra,
    }),
    issue: detail.issue,
  }
}

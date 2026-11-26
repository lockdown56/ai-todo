/**
 * Task prompt rendering: the text a DSH session starts from when the board
 * hands it a task instead of a GitLab issue.
 *
 * A linked task fills the repository and branch placeholders from its issue's
 * project; an unlinked one keeps explicit placeholders, so the prompt is honest
 * about what it does not know.
 *
 * @module @local/task-board/host/task-prompt
 */
import { renderTemplate } from './prompt.ts'
import type { ProjectEntry, Settings, TaskSummary } from './types.ts'

/** Built-in template used when the row does not configure one. */
export const DEFAULT_TASK_TEMPLATE = [
  '请处理下面这个任务。',
  '',
  '## 任务',
  '{{title}}',
  '',
  '## 说明',
  '{{description}}',
  '',
  '## 来源',
  '{{issue}} {{url}}',
  '',
  '## 上下文',
  '- 清单: {{list}}',
  '- 状态: {{status}}',
  '- 优先级: {{priority}}',
  '- 截止: {{due}}',
  '- 仓库: {{project}} · 分支: {{branch}}',
  '',
  '## 要求',
  '{{prompt}}',
].join('\n')

/** Values that stand in for an absent field. */
const EMPTY_FIELD = '（无）'
const EMPTY_PROJECT = '（未关联仓库）'
const EMPTY_BRANCH = '（未指定分支）'

/** Human labels for the workflow statuses. */
const STATUS_LABELS: Record<number, string> = {
  0: '未开始',
  1: '进行中',
  2: '已完成',
  3: '待审查',
}

/** Human labels for the priorities. */
const PRIORITY_LABELS: Record<number, string> = {
  0: '无',
  1: '低',
  3: '中',
  5: '高',
}

/** Format one ISO timestamp as a local date, or '' when unset. */
function dateText(value: string | null): string {
  if (value === null || value === '') return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10)
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${parsed.getFullYear()}-${month}-${day}`
}

/** What this module needs from the plugin. */
export interface TaskPromptDeps {
  settings: () => Settings
  /** Resolve one project path to the configured entry, or null when unknown. */
  projectEntry: (path: string) => ProjectEntry | null
}

/**
 * Build the prompt and context for one task.
 * @param deps - settings and project lookup.
 * @param task - the task to render.
 * @param input - branch override and extra instructions.
 * @returns prompt text and the context JSON the page copies.
 */
export function buildTaskPrompt(
  deps: TaskPromptDeps,
  task: TaskSummary,
  input: { branch?: unknown; extra?: unknown },
): { prompt: string; context: Record<string, string> } {
  const settings = deps.settings()
  const entry = task.link === null ? null : deps.projectEntry(task.link.project)
  const requestedBranch = typeof input.branch === 'string' ? input.branch.trim() : ''
  const branch = requestedBranch !== '' ? requestedBranch : (entry?.branch ?? '')
  const extra = typeof input.extra === 'string' ? input.extra.trim() : ''
  const issue = task.link === null ? '' : `${task.link.project}#${task.link.iid}`
  const url = task.link?.url ?? ''
  const values: Record<string, string> = {
    title: task.title,
    description: task.description.trim() === '' ? EMPTY_FIELD : task.description.trim(),
    list: task.listName === '' ? EMPTY_FIELD : task.listName,
    status: STATUS_LABELS[task.status] ?? EMPTY_FIELD,
    priority: PRIORITY_LABELS[task.priority] ?? EMPTY_FIELD,
    due: dateText(task.dueAt) || EMPTY_FIELD,
    issue: issue === '' ? EMPTY_FIELD : issue,
    url: url === '' ? EMPTY_FIELD : url,
    project: entry === null || entry.path === '' ? EMPTY_PROJECT : entry.path,
    branch: branch === '' ? EMPTY_BRANCH : branch,
    prompt: extra === '' ? EMPTY_FIELD : extra,
  }
  const template = settings.taskTemplate === '' ? DEFAULT_TASK_TEMPLATE : settings.taskTemplate
  return {
    prompt: renderTemplate(template, values),
    context: {
      task: task.id,
      title: task.title,
      list: task.listName,
      status: String(task.status),
      priority: String(task.priority),
      due: task.dueAt ?? '',
      issue,
      project: entry?.path ?? '',
      branch,
      prompt: extra,
    },
  }
}

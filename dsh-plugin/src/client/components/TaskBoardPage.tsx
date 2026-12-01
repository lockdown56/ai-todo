/**
 * The board page.
 *
 * Two views share one snapshot: the **Tasks** view renders the AI 清单 tasks the
 * board tracks in three workflow columns, the **Issues** view keeps the GitLab
 * issue list and its edit/comment surface. Selecting a task or an issue opens the
 * matching detail surface; the assistant conversation and its session live at the
 * page level so either view can start one.
 *
 * @module @local/task-board/client/components/TaskBoardPage
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { callApi } from '../api.ts'
import { copyText } from '../clipboard.ts'
import pageCss from '../css/page.css?inline'
import { ageText, dateText, format } from '../locales/index.ts'
import type { Translate } from '../locales/index.ts'
import { service } from '../plugin-context.ts'
import { readIssueFilter, readScope, readView, writeIssueFilter, writeScope, writeView } from '../preferences.ts'
import type { BoardView } from '../preferences.ts'
import type { SessionCreator, SessionsService, WorkspaceService, WorkspacesService } from '../plugin-context.ts'
import type {
  ActionRun,
  ActionSummary,
  AgentRunCard,
  BoardSession,
  Candidates,
  ChatEntry,
  Detail,
  Filters,
  IssueFilterDefinition,
  IssueFilterDraft,
  IssueFilterRun,
  IssueSummary,
  PromptState,
  RuleCondition,
  RuleGroup,
  RuleNode,
  SmartListDraft,
  SmartListMeta,
  Snapshot,
  TaskDraft,
  TaskPromptResult,
  TaskSummary,
  TodoListMeta,
  WorkspaceItem,
} from '../types.ts'
import { AgentBoard } from './AgentBoard.tsx'
import { ActionsView } from './ActionsView.tsx'
import { Banner } from './Banner.tsx'
import type { EditForm } from './IssueDetail.tsx'
import { IssueDetail } from './IssueDetail.tsx'
import { IssuePicker } from './IssuePicker.tsx'
import { IssueRow } from './IssueRow.tsx'
import { Menu } from './Menu.tsx'
import { FilterPicker, filterScopeId, filterScopeValue } from './FilterPicker.tsx'
import { FilterManagerDialog } from './FilterManagerDialog.tsx'
import { IssueFilterDialog } from './IssueFilterDialog.tsx'
import { listScopeValue, ScopePicker, smartScopeValue } from './ScopePicker.tsx'
import { SmartListDialog } from './SmartListDialog.tsx'
import { sourceLabel, TaskCard, TASK_COLUMNS } from './TaskCard.tsx'
import type { ChecklistBinding } from './TaskChecklist.tsx'
import { TaskDetailPanel } from './TaskDetailPanel.tsx'
import { TaskDialog } from './TaskDialog.tsx'

/** Stable empty list so a missing workspace source never reallocates. */
const NO_WORKSPACES: WorkspaceItem[] = []

/** The board's three views. */
type View = BoardView

/** The props the framework hands the main-panel component. */
export interface PageProps {
  t?: Translate
  useWorkspaces?: (selector: (state: { items: WorkspaceItem[] }) => WorkspaceItem[]) => WorkspaceItem[]
  SessionProvider?: (props: { session: unknown; children: ReactNode }) => ReactNode
  renderSlot?: (name: string, params: Record<string, unknown>) => ReactNode
}

function RefreshButton({ t, label = t('refresh'), busy = false, disabled = false, onRefresh }: {
  t: Translate
  label?: string
  busy?: boolean
  disabled?: boolean
  onRefresh: () => Promise<unknown>
}): ReactNode {
  const [pending, setPending] = useState(false)
  const refreshing = busy || pending

  async function handleRefresh(): Promise<void> {
    setPending(true)
    // Give even a fast response enough time to show a full rotation.
    const feedback = new Promise<void>(resolve => setTimeout(resolve, 600))
    try {
      await onRefresh()
    } finally {
      await feedback
      setPending(false)
    }
  }

  return (
    <button
      type="button"
      className="tb-btn tb-refresh-btn"
      aria-label={refreshing ? t('refreshing') : label}
      aria-busy={refreshing}
      disabled={disabled || refreshing}
      onClick={handleRefresh}
    >
      <svg className="tb-refresh-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 7v5h-5M4 17v-5h5M4.9 8.2A8 8 0 0 1 20 12M4 12a8 8 0 0 0 15.1 3.8" />
      </svg>
      <span className="tb-refresh-label">
        <span hidden={refreshing}>{t('refresh')}</span>
        <span hidden={!refreshing}>{t('refreshing')}</span>
      </span>
    </button>
  )
}

/** The board page. */
export function TaskBoardPage(props: PageProps): ReactNode {
  const t: Translate = typeof props.t === 'function' ? props.t : key => key
  const useWorkspaces = typeof props.useWorkspaces === 'function'
    ? props.useWorkspaces
    : () => NO_WORKSPACES
  const workspaceItems = useWorkspaces(state => state.items) ?? NO_WORKSPACES

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  // The tab the board opens on is the one last used: a reload after a session
  // spent on the Issue view must not land back on the task board.
  const [view, setView] = useState<View>(() => readView())
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [syncingTasks, setSyncingTasks] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Tasks view state.
  const [tasksSearch, setTasksSearch] = useState('')
  // One scope for the whole board: '' is every task, 'smart:<id>' a smart list,
  // 'list:<name>' one AI 清单 list. The last choice survives a reload, so a
  // refresh does not silently widen the board back to every task.
  const [scope, setScope] = useState(() => readScope())
  const [smartTasks, setSmartTasks] = useState<TaskSummary[] | null>(null)
  const [smartLoading, setSmartLoading] = useState(false)
  const [smartBusy, setSmartBusy] = useState(false)
  const [smartError, setSmartError] = useState<string | null>(null)
  const [smartDialog, setSmartDialog] = useState<{ smartList: SmartListMeta | null } | null>(null)
  // The Issue view's own scope: 'filter:<id>' is one saved filter, '' is the
  // unfiltered list. Kept apart from the task view's scope so switching views
  // never drags one view's narrowing into the other.
  const [issueFilterScope, setIssueFilterScope] = useState(() => readIssueFilter())
  const [filterDialog, setFilterDialog] = useState<{ filter: IssueFilterDefinition | null } | null>(null)
  const [filterBusy, setFilterBusy] = useState(false)
  const [filterError, setFilterError] = useState<string | null>(null)
  // One dialog at a time: the manager and the rule editor never stack, so a
  // save from the editor closes back to the list it was opened from.
  const [manageOpen, setManageOpen] = useState(false)
  const [manageError, setManageError] = useState<string | null>(null)
  const [filterLoading, setFilterLoading] = useState(false)
  // Sequence of picker choices, so a slow failed read cannot roll back a newer
  // choice the user made while it was in flight.
  const filterPickSeq = useRef(0)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [extraTasks, setExtraTasks] = useState<Record<string, TaskSummary>>({})
  const [taskBusy, setTaskBusy] = useState('')
  const [draggedTaskId, setDraggedTaskId] = useState('')
  const [dropStatus, setDropStatus] = useState<0 | 1 | 3 | null>(null)
  const [taskDialog, setTaskDialog] = useState<
    { mode: 'create'; issue: { project: string; iid: number } | null }
    | { mode: 'edit'; taskId: string }
    | null
  >(null)
  const [taskDialogError, setTaskDialogError] = useState<string | null>(null)
  const [issuePickerTask, setIssuePickerTask] = useState<string | null>(null)
  const [taskPrompt, setTaskPrompt] = useState<{ taskId: string; prompt: string; context: Record<string, string> | null }>({
    taskId: '',
    prompt: '',
    context: null,
  })
  const [taskPromptExtra, setTaskPromptExtra] = useState('')
  const [taskGenerating, setTaskGenerating] = useState(false)
  const [taskStarting, setTaskStarting] = useState(false)

  // Issues view state.
  const [selected, setSelected] = useState<number | null>(null)
  const [activeIssue, setActiveIssue] = useState<{ project: string; iid: number } | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [filters, setFilters] = useState<Filters>({ state: '', search: '', assignee: '', project: '' })
  const [editor, setEditor] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<EditForm>({ title: '', description: '' })
  const [saving, setSaving] = useState(false)
  const [commentBody, setCommentBody] = useState('')
  const [commenting, setCommenting] = useState(false)
  const [stateBusy, setStateBusy] = useState(false)
  const [promptState, setPromptState] = useState<PromptState>({ branch: '', extra: '', prompt: '', context: null })
  const [generating, setGenerating] = useState(false)
  const [starting, setStarting] = useState(false)
  const [labelBusy, setLabelBusy] = useState('')
  const [candidates, setCandidates] = useState<Candidates | null>(null)
  const [chosenWorkspace, setChosenWorkspace] = useState('')
  const [savingScope, setSavingScope] = useState(false)
  const [boardSession, setBoardSession] = useState<BoardSession | null>(null)
  const [chatList, setChatList] = useState<ChatEntry[]>([])
  const [chatCollapsed, setChatCollapsed] = useState(false)
  const [openingChat, setOpeningChat] = useState(false)
  const [endingChat, setEndingChat] = useState(false)
  const [linkedTasks, setLinkedTasks] = useState<TaskSummary[]>([])
  const [linkedTasksBusy, setLinkedTasksBusy] = useState(false)
  const [linkedTasksError, setLinkedTasksError] = useState<string | null>(null)
  const [linkedTasksShowDone, setLinkedTasksShowDone] = useState(false)
  const linkedTasksSectionRef = useRef<HTMLDivElement>(null)
  const linkedTasksTarget = useRef<{ project: string; iid: number } | null>(null)

  // Actions view state: the open run is polled until it settles.
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null)
  const [actionRun, setActionRun] = useState<ActionRun | null>(null)
  const [actionRuns, setActionRuns] = useState<ActionRun[]>([])
  const [actionBusy, setActionBusy] = useState('')
  const [actionRunError, setActionRunError] = useState<string | null>(null)
  const [labelPicker, setLabelPicker] = useState<
    { project: string; iid: number; labels: Array<{ name: string; color: string }> } | null
  >(null)
  const autoSynced = useRef(false)
  const autoSyncedIssues = useRef(false)

  const applySnapshot = useCallback((next: Snapshot) => {
    setSnapshot(next)
    setError(null)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const next = await callApi<Snapshot>('state')
      applySnapshot(next)
      return next
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      return null
    } finally {
      setLoading(false)
    }
  }, [applySnapshot])

  const sync = useCallback(async (path?: string) => {
    setSyncing(true)
    setActionError(null)
    try {
      const next = await callApi<Snapshot>('sync', path === undefined ? {} : { project: path })
      applySnapshot(next)
      setNotice(null)
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setSyncing(false)
    }
  }, [applySnapshot, t])

  /** Read the tasks the selected smart list selects. */
  const refreshSmartTasks = useCallback(async (id: string, { quiet = false }: { quiet?: boolean } = {}) => {
    if (id === '') {
      setSmartTasks(null)
      return
    }
    // A background read leaves the board as it is instead of flashing the hint.
    if (!quiet) setSmartLoading(true)
    try {
      const result = await callApi<{ tasks: TaskSummary[] }>('smartListTasks', { smartListId: id })
      setSmartTasks(result.tasks)
      setSmartError(null)
    } catch (failure) {
      setSmartError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (!quiet) setSmartLoading(false)
    }
  }, [])

  const smartScopeId = scope.startsWith('smart:') ? scope.slice('smart:'.length) : ''

  useEffect(() => {
    void refreshSmartTasks(smartScopeId)
  }, [refreshSmartTasks, smartScopeId])

  /** Re-read the active scope after a write that may change its members. */
  const refreshScope = useCallback((): void => {
    if (smartScopeId !== '') void refreshSmartTasks(smartScopeId)
  }, [refreshSmartTasks, smartScopeId])

  /**
   * Read the board, forcing the Host to read AI 清单 again instead of answering
   * from its freshness window, and re-read the smart list the board is scoped to:
   * that list is its own read, so refreshing the task cache alone leaves it stale.
   */
  const readTasks = useCallback(async ({ quiet = false } = {}) => {
    const next = await callApi<Snapshot>('tasks')
    applySnapshot(next)
    if (smartScopeId !== '') await refreshSmartTasks(smartScopeId, { quiet })
    return next
  }, [applySnapshot, refreshSmartTasks, smartScopeId])

  const readAgents = useCallback(async () => {
    const agents = await callApi<Pick<Snapshot, 'agentRuns' | 'agentRunsError' | 'agentHistoryHasMore'>>('agentRunsRefresh')
    setSnapshot(current => current === null ? null : { ...current, ...agents })
    setError(null)
  }, [])

  const readVisibleBoard = useCallback(async (quiet = false) => {
    if (view === 'agents') await readAgents()
    else await readTasks({ quiet })
  }, [readAgents, readTasks, view])

  const refreshTasks = useCallback(async () => {
    setSyncingTasks(true)
    try {
      await readVisibleBoard()
      setNotice(null)
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setSyncingTasks(false)
    }
  }, [readVisibleBoard, t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Both task boards refresh while visible to pick up AI 清单 updates.
  useEffect(() => {
    if (view !== 'tasks' && view !== 'agents') return undefined
    const update = () => {
      if (globalThis.document?.visibilityState !== 'visible') return
      void readVisibleBoard(true).catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
    }
    if (view === 'agents') update()
    const timer = setInterval(update, view === 'agents' ? 3_000 : 30_000)
    return () => clearInterval(timer)
  }, [readVisibleBoard, view])

  // The issue view still syncs once on first open, but only once the user is
  // actually looking at it: the task board must not wait for GitLab.
  useEffect(() => {
    if (view !== 'issues' || autoSyncedIssues.current) return
    const current = snapshot
    if (current === null || current.syncedAt !== null || !current.autoSyncOnOpen) return
    autoSyncedIssues.current = true
    try {
      void sync()
    } catch {
      // sync() already reports the failure in the banner.
    }
  }, [snapshot, sync, view])

  useEffect(() => {
    const onFocus = (): void => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  // The Host creates and registers the board's default workspace on demand.
  const preparedWorkspace = useRef(false)
  useEffect(() => {
    if (preparedWorkspace.current) return
    const wanted = snapshot?.defaultWorkspacePath
    const current = snapshot
    if (typeof wanted !== 'string' || wanted === '') return
    if (typeof current?.defaultWorkspaceId === 'string' && current.defaultWorkspaceId !== '') return
    preparedWorkspace.current = true
    void (async () => {
      try {
        const result = await callApi<{ snapshot?: Snapshot; error?: string }>('workspace')
        if (result?.snapshot !== undefined) applySnapshot(result.snapshot)
        if (typeof result?.error === 'string' && result.error !== '') {
          setActionError(format(t, t('workspaceFailed'), { message: result.error }))
        }
      } catch (failure) {
        setActionError(format(t, t('workspaceFailed'), {
          message: failure instanceof Error ? failure.message : String(failure),
        }))
      }
    })()
  }, [applySnapshot, snapshot?.defaultWorkspaceId, snapshot?.defaultWorkspacePath, t])

  // The issue filter follows the Host's configured issue state.
  useEffect(() => {
    const wanted = snapshot?.defaultState
    if (typeof wanted !== 'string' || wanted === '') return
    setFilters(current => (current.state === wanted ? current : { ...current, state: wanted }))
  }, [snapshot?.defaultState])

  const projects = Array.isArray(snapshot?.projects) ? snapshot.projects : []
  const allIssues = Array.isArray(snapshot?.issues) ? snapshot.issues : []
  const openTasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const lists: TodoListMeta[] = Array.isArray(snapshot?.lists) ? snapshot.lists : []
  const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : []
  const smartLists: SmartListMeta[] = Array.isArray(snapshot?.smartLists) ? snapshot.smartLists : []
  const listGroups = Array.isArray(snapshot?.groups) ? snapshot.groups : []
  const actionList: ActionSummary[] = Array.isArray(snapshot?.actions) ? snapshot.actions : []
  const selectedSmartList = smartLists.find(list => list.id === smartScopeId) ?? null
  const savedFilters: IssueFilterDefinition[] = Array.isArray(snapshot?.issueFilters) ? snapshot.issueFilters : []
  const activeFilterRun = snapshot?.issueFilterRun ?? null
  const activeFilterId = filterScopeId(issueFilterScope)
  const listScopeName = scope.startsWith('list:') ? scope.slice('list:'.length) : ''
  const defaultTaskList = lists.find(list => list.name === listScopeName && listScopeName !== '')?.id
    ?? snapshot?.todoSettings?.list ?? ''
  const defaultTaskPriority = snapshot?.todoSettings?.priority ?? 'none'
  const boardTasks = smartScopeId === ''
    ? (listScopeName === '' ? openTasks : openTasks.filter(task => task.listName === listScopeName))
    : (smartTasks ?? [])
  const projectPath = filters.project
  // A new issue goes to the project the Issue view is narrowed to, or else the
  // board's first configured project.
  const issueProjectPaths = Array.isArray(snapshot?.issueProjects) ? snapshot.issueProjects : []
  const defaultIssueProject = issueProjectPaths.includes(projectPath) ? projectPath : (issueProjectPaths[0] ?? '')
  const mineOnly = snapshot?.assignee === 'me'
  const todoDisabled = snapshot?.todoStatus === 'disabled'

  // A scope removed on the AI 清单 side (a deleted smart list, a renamed list)
  // drops back to every task instead of an empty board with no way out. The
  // check waits until metadata was actually read: before the first successful
  // read the lists are empty, and judging against them would discard the scope
  // the page just restored from storage.
  const metaRead = typeof snapshot?.taskSyncedAt === 'number'
  useEffect(() => {
    if (scope === '' || !metaRead) return
    const known = scope.startsWith('smart:')
      ? smartLists.some(list => list.id === smartScopeId)
      : lists.some(list => listScopeValue(list.name) === scope)
    if (known) return
    setScope('')
    setNotice(t('scopeRemoved'))
  }, [lists, metaRead, scope, smartLists, smartScopeId, t])

  // Remember the view for the next page load.
  useEffect(() => { writeView(view) }, [view])

  // Remember the choice for the next page load.
  useEffect(() => { writeScope(scope) }, [scope])

  // Remember the filter for the next page load.
  useEffect(() => { writeIssueFilter(issueFilterScope) }, [issueFilterScope])

  const allTaskById = useMemo(() => {
    const map = new Map<string, TaskSummary>()
    for (const task of openTasks) map.set(task.id, task)
    for (const [id, task] of Object.entries(extraTasks)) map.set(id, task)
    return map
  }, [extraTasks, openTasks])

  // A filter reads the projects it names, so the project control narrows to that
  // set: offering a project the filter never read would show an empty list and
  // read as a broken filter rather than as a project outside its scope.
  // Memoized because an effect below depends on it: a fresh array on every
  // render would re-run that effect each time.
  const projectChoices = useMemo(() => {
    const activeDef = savedFilters.find(filter => filter.id === activeFilterId)
    return activeDef !== undefined && activeDef.projects.length > 0
      ? projects.filter(project => activeDef.projects.includes(project.path))
      : projects
  }, [activeFilterId, projects, savedFilters])
  const detailProject = detail?.issue?.project || activeIssue?.project || projectPath
  const activeProject = projects.find(project => project.path === projectPath) ?? null
  const projectIssues = projectPath === ''
    ? allIssues
    : allIssues.filter(issue => issue.project === projectPath)

  // A project chosen before a filter was applied may sit outside that filter's
  // reads; keeping it would filter the new list down to nothing.
  useEffect(() => {
    if (projectPath === '') return
    if (projectChoices.some(project => project.path === projectPath)) return
    setFilters(current => ({ ...current, project: '' }))
  }, [projectChoices, projectPath])

  useEffect(() => {
    setSelected(null)
    setActiveIssue(null)
    setDetail(null)
    setDetailError(null)
    setEditor(null)
    setChosenWorkspace('')
    setPromptState(current => ({ ...current, branch: '', prompt: '', context: null, extra: '' }))
  }, [projectPath])

  useEffect(() => {
    const target = detailProject || projectPath
    if (target === '') {
      setCandidates(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const next = await callApi<Candidates>('meta', { project: target })
        if (!cancelled) setCandidates(next)
      } catch {
        if (!cancelled) setCandidates(null)
      }
    })()
    return () => { cancelled = true }
  }, [detailProject, projectPath])

  const visibleIssues = useMemo(() => {
    const search = filters.search.trim().toLowerCase()
    const assignee = filters.assignee
    const wanted = filters.state === '' ? 'opened' : filters.state
    return projectIssues.filter((issue) => {
      if (wanted !== 'all' && issue.state !== wanted) return false
      if (assignee !== '' && !issue.assignees.some(person => person.username === assignee)) return false
      if (search !== '' && !issue.title.toLowerCase().includes(search)) return false
      return true
    })
  }, [filters, projectIssues])

  const assigneeOptions = useMemo(() => {
    const names = new Set<string>()
    for (const issue of projectIssues) {
      for (const person of issue.assignees) names.add(person.username)
    }
    return [...names].sort()
  }, [projectIssues])

  /**
   * The values a filter condition may suggest.
   *
   * A filter spans projects, so the candidates are the union of what the current
   * issue list carries and what the current project's metadata reports: binding
   * them to one project would hide labels that only exist in another.
   */
  const filterCandidates = useMemo(() => {
    const labels = new Set<string>()
    const milestones = new Set<string>()
    const members = new Set<string>()
    for (const issue of allIssues) {
      for (const label of issue.labels) labels.add(label)
      if (issue.milestone !== null) milestones.add(issue.milestone)
      for (const person of issue.assignees) members.add(person.username)
      if (issue.author !== null) members.add(issue.author.username)
    }
    for (const label of candidates?.labels ?? []) if (label.name !== '') labels.add(label.name)
    for (const milestone of candidates?.milestones ?? []) if (milestone.title !== '') milestones.add(milestone.title)
    for (const member of candidates?.members ?? []) if (member.username !== '') members.add(member.username)
    return {
      labels: [...labels].sort(),
      milestones: [...milestones].sort(),
      members: [...members].sort(),
    }
  }, [allIssues, candidates])

  /** How many open tasks point at each issue. */
  const taskCountByIssue = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of openTasks) {
      if (task.link === null) continue
      const key = `${task.link.project}#${task.link.iid}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [openTasks])

  const issueOfTask = useCallback((task: TaskSummary): IssueSummary | null => {
    if (task.link === null) return null
    return allIssues.find(issue => issue.project === task.link?.project && issue.iid === task.link?.iid) ?? null
  }, [allIssues])

  const issueOfLink = useCallback((project: string, iid: number): IssueSummary | null => (
    allIssues.find(issue => issue.project === project && issue.iid === iid) ?? null
  ), [allIssues])

  const setMineOnly = useCallback(async (onlyMine: boolean) => {
    setSavingScope(true)
    setActionError(null)
    try {
      await callApi('settingsSave', { assignee: onlyMine ? 'me' : '' })
      await sync()
      await refresh()
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setSavingScope(false)
    }
  }, [refresh, sync, t])

  const resolveWorkspace = useCallback((path: string, workspaceOverride = chosenWorkspace): { uiWorkspace?: WorkspaceService; workspaceId?: string } => {
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    if (uiWorkspace === undefined) return { uiWorkspace: undefined, workspaceId: undefined }
    if (workspaceOverride !== '') return { uiWorkspace, workspaceId: workspaceOverride }
    const bound = projects.find(project => project.path === path)?.workspaceId ?? ''
    if (bound !== '') return { uiWorkspace, workspaceId: bound }
    const hint = path.split('/').pop() ?? ''
    const match = hint === ''
      ? undefined
      : workspaceItems.find(item => (
          item.title === path
          || item.title === hint
          || item.path.split(/[\\/]/).filter(Boolean).pop() === hint
        ))
    if (match !== undefined) return { uiWorkspace, workspaceId: match.workspaceId }
    const configured = snapshot?.defaultWorkspaceId
    if (typeof configured === 'string' && configured !== '') {
      return { uiWorkspace, workspaceId: configured }
    }
    return { uiWorkspace, workspaceId: undefined }
  }, [
    chosenWorkspace,
    projects,
    snapshot?.defaultWorkspaceId,
    workspaceItems,
  ])

  const persistChatList = useCallback(async (entries: ChatEntry[]) => {
    try {
      await callApi('settingsSave', { chats: entries.map(entry => entry.sessionId) })
    } catch {
      // A profile that cannot persist still keeps the list for this session.
    }
  }, [])

  /**
   * Show the board conversation: an already open one expands again, otherwise
   * the board's workspace is connected and its Session retained for the panel.
   */
  const openAssistant = useCallback(async () => {
    if (openingChat) return
    if (boardSession !== null) {
      setChatCollapsed(false)
      setActionError(null)
      return
    }
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    const sessions = service<SessionsService>('sessions')
    if (uiWorkspace === undefined) {
      setActionError(t('askNoSession'))
      return
    }
    if (sessions === undefined) {
      setActionError(t('askNoSessionStore'))
      return
    }
    const { workspaceId } = resolveWorkspace(detailProject || projectPath)
    if (workspaceId === undefined) {
      setActionError(t('askNoWorkspace'))
      return
    }
    setOpeningChat(true)
    try {
      let sessionId = ''
      try {
        sessionId = await uiWorkspace.connectWorkspace(workspaceId)
      } catch (connectFailure) {
        const creator = service<SessionCreator>('remote.session')
        if (creator === undefined || typeof creator.create !== 'function') throw connectFailure
        const created = await creator.create({ workspaceId })
        sessionId = created?.sessionId ?? ''
      }
      if (typeof sessionId !== 'string' || sessionId === '') {
        setActionError(t('askNoSession'))
        return
      }
      const reference = sessions.retain(sessionId, { source: 'taskBoard' })
      setBoardSession(current => {
        current?.reference?.release?.()
        return { sessionId, reference }
      })
      const title = sessions.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId
      setChatList(current => {
        const next = [{ sessionId, title, openedAt: Date.now() },
          ...current.filter(entry => entry.sessionId !== sessionId)]
        void persistChatList(next)
        return next
      })
      setChatCollapsed(false)
      setActionError(null)
      setNotice(t('chatOpened'))
    } catch (failure) {
      setActionError(format(t, t('sessionFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setOpeningChat(false)
    }
  }, [boardSession, detailProject, openingChat, persistChatList, projectPath, resolveWorkspace, t])

  const switchConversation = useCallback((sessionId: string) => {
    if (boardSession !== null && boardSession.sessionId === sessionId) {
      setChatCollapsed(false)
      return
    }
    const sessions = service<SessionsService>('sessions')
    if (sessions === undefined) {
      setActionError(t('askNoSessionStore'))
      return
    }
    try {
      const reference = sessions.retain(sessionId, { source: 'taskBoard' })
      setBoardSession(current => {
        current?.reference?.release?.()
        return { sessionId, reference }
      })
      setChatCollapsed(false)
      setActionError(null)
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [boardSession, t])

  const restoredChats = useRef(false)
  useEffect(() => {
    if (restoredChats.current || chatList.length > 0) return
    const remembered = Array.isArray(snapshot?.chats) ? snapshot.chats : []
    if (remembered.length === 0) return
    restoredChats.current = true
    const sessions = service<SessionsService>('sessions')
    if (sessions === undefined) return
    const list = sessions.list.getSnapshot()
    const restored = remembered
      .filter((id): id is string => list.byId[id] !== undefined)
      .map(id => ({ sessionId: id, title: list.byId[id]?.displayTitle ?? id, openedAt: 0 }))
    if (restored.length > 0) setChatList(restored)
  }, [chatList.length, snapshot?.chats])

  useEffect(() => () => { boardSession?.reference?.release?.() }, [boardSession])

  const endConversation = useCallback(async () => {
    if (boardSession === null) return
    setEndingChat(true)
    const { reference, sessionId } = boardSession
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    try {
      reference?.release?.()
      setBoardSession(null)
      setChatCollapsed(false)
      setChatList(current => {
        const next = current.filter(entry => entry.sessionId !== sessionId)
        void persistChatList(next)
        return next
      })
      if (uiWorkspace !== undefined) {
        await uiWorkspace.archiveSession(sessionId, { stopActivity: true })
      }
      setNotice(t('chatEnded'))
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setEndingChat(false)
    }
  }, [boardSession, persistChatList, t])

  /* ---------------- issue filters ---------------- */

  /**
   * Read one saved filter and make it the Issue view's list.
   *
   * The Host replaces its issue cache, so the snapshot that comes back is the
   * whole new list — the page never filters locally for a saved filter, which is
   * what lets a filter match issues beyond what the board had synced.
   */
  const runIssueFilter = useCallback(async (filterId: string): Promise<boolean> => {
    if (filterId === '') return true
    setFilterLoading(true)
    setActionError(null)
    try {
      const result = await callApi<{ filter: IssueFilterDefinition; run: IssueFilterRun; snapshot: Snapshot }>(
        'issueFilterRun',
        { filterId },
      )
      applySnapshot(result.snapshot)
      // The state control is a local narrowing on top of the cache; a filter
      // that carries its own state condition would otherwise hide its own rows.
      setFilters(current => ({ ...current, state: 'all' }))
      return true
    } catch (failure) {
      setActionError(format(t, t('filterRunFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
      return false
    } finally {
      setFilterLoading(false)
    }
  }, [applySnapshot, t])

  /**
   * Switch the Issue view between the unfiltered list and one saved filter.
   *
   * The choice is provisional until the list behind it arrives: a read that
   * fails restores the previous selection, so the trigger never names a filter
   * whose rows are not there and a reload does not come back to a failing one.
   */
  const pickIssueFilter = useCallback((value: string): void => {
    const previous = issueFilterScope
    const seq = ++filterPickSeq.current
    setIssueFilterScope(value)
    const id = filterScopeId(value)
    void (async () => {
      if (id === '') {
        // Back to every issue: a plain sync is the unfiltered read, and it also
        // clears the filter the Host remembers.
        setFilterLoading(true)
        try {
          const next = await callApi<Snapshot>('sync')
          applySnapshot(next)
        } catch (failure) {
          if (seq === filterPickSeq.current) setIssueFilterScope(previous)
          setActionError(format(t, t('syncFailed'), {
            message: failure instanceof Error ? failure.message : String(failure),
          }))
        } finally {
          setFilterLoading(false)
        }
        return
      }
      if (!(await runIssueFilter(id)) && seq === filterPickSeq.current) setIssueFilterScope(previous)
    })()
  }, [applySnapshot, issueFilterScope, runIssueFilter, t])

  const saveIssueFilter = useCallback(async (draft: IssueFilterDraft) => {
    setFilterBusy(true)
    setFilterError(null)
    try {
      const result = await callApi<{ filter: IssueFilterDefinition; snapshot: Snapshot }>('issueFilterSave', {
        filterId: draft.filterId,
        name: draft.name,
        projects: draft.projects,
        rule: draft.rule,
      })
      applySnapshot(result.snapshot)
      setFilterDialog(null)
      setIssueFilterScope(filterScopeValue(result.filter.id))
      // An edit keeps the id, so the effect that runs a restored filter would
      // see the same id and skip it, leaving the list on the old rule. The
      // cache is only correct once it has been re-read.
      if (filterScopeId(issueFilterScope) === result.filter.id) void runIssueFilter(result.filter.id)
      setNotice(t('filterSaved'))
    } catch (failure) {
      setFilterError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setFilterBusy(false)
    }
  }, [applySnapshot, issueFilterScope, runIssueFilter, t])

  /**
   * Delete one saved filter.
   *
   * The manager deletes any row and stays open so several can go in a row; the
   * rule editor deletes the filter it shows, so that surface closes. Only the
   * filter being shown is replaced: deleting another one leaves the list alone.
   * @param filterId - the filter to delete.
   * @param fromManager - whether the manager is the surface that asked.
   */
  const deleteIssueFilter = useCallback(async (filterId: string, fromManager = false) => {
    setFilterBusy(true)
    setFilterError(null)
    setManageError(null)
    try {
      const result = await callApi<{ snapshot: Snapshot }>('issueFilterDelete', { filterId })
      applySnapshot(result.snapshot)
      if (filterId === filterScopeId(issueFilterScope)) setIssueFilterScope('')
      if (!fromManager) setFilterDialog(null)
      setNotice(t('filterDeleted'))
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      // Report the failure on the surface the click came from, and in the
      // standing banner: closing the panel must not be the end of the story.
      if (fromManager) setManageError(message)
      else setFilterError(message)
      setActionError(format(t, t('filterDeleteFailed'), { message }))
    } finally {
      setFilterBusy(false)
    }
  }, [applySnapshot, issueFilterScope, t])

  // The remembered issue filter is applied once the board has reported its
  // filters: before that read the list is empty, and judging against it would
  // discard the id the page just restored from storage.
  const filtersRead = snapshot !== null
  useEffect(() => {
    if (!filtersRead || activeFilterId === '') return
    if (activeFilterRun?.filterId === activeFilterId) return
    const known = savedFilters.some(filter => filter.id === activeFilterId)
    if (!known) {
      setIssueFilterScope('')
      setNotice(t('filterRemoved'))
      return
    }
    void runIssueFilter(activeFilterId)
  }, [activeFilterId, activeFilterRun?.filterId, filtersRead, runIssueFilter, savedFilters, t])

  /* ---------------- issue actions ---------------- */

  const loadDetail = useCallback(async (path: string, iid: number | null, refreshDetail?: boolean): Promise<Detail | null> => {
    setDetailLoading(true)
    setDetailError(null)
    try {
      const next = await callApi<Detail>('detail', { project: path, iid, refresh: refreshDetail === true })
      setDetail(next)
      if (refreshDetail !== true) {
        setPromptState(current => ({ ...current, prompt: '', context: null }))
      }
      return next
    } catch (failure) {
      setDetailError(failure instanceof Error ? failure.message : String(failure))
      return null
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const selectIssue = useCallback(async ({ project, iid }: IssueSummary, openLinkedTasks = false) => {
    if (project === '') return
    linkedTasksTarget.current = openLinkedTasks ? { project, iid } : null
    if (openLinkedTasks) setLinkedTasksShowDone(true)
    setSelected(iid)
    setActiveIssue({ project, iid })
    setPromptState(current => ({ ...current, branch: '' }))
    setDetail(null)
    setEditor(null)
    setActionError(null)
    setNotice(null)
    await loadDetail(project, iid, false)
  }, [loadDetail])

  const runAction = useCallback(async <T,>(operation: () => Promise<T>, successMessage?: string): Promise<T | null> => {
    setActionError(null)
    setNotice(null)
    try {
      const result = await operation()
      if (successMessage !== undefined) setNotice(successMessage)
      return result
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
      return null
    }
  }, [t])

  const saveEdit = useCallback(async () => {
    if (detail === null || editor === null) return
    setSaving(true)
    const result = await runAction(() => callApi<{ snapshot: Snapshot }>('update', {
      project: detailProject,
      iid: detail.issue.iid,
      patch: { title: editForm.title, description: editForm.description },
    }), t('saved'))
    setSaving(false)
    if (result === null) return
    setEditor(null)
    applySnapshot(result.snapshot)
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [applySnapshot, detail, detailProject, editForm, editor, loadDetail, runAction, t])

  const toggleState = useCallback(async () => {
    if (detail === null) return
    setStateBusy(true)
    const closing = detail.issue.state !== 'closed'
    const result = await runAction(() => callApi<{ snapshot: Snapshot }>('update', {
      project: detailProject,
      iid: detail.issue.iid,
      patch: { stateEvent: closing ? 'close' : 'reopen' },
    }), t('saved'))
    setStateBusy(false)
    if (result === null) return
    applySnapshot(result.snapshot)
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [applySnapshot, detail, detailProject, loadDetail, runAction, t])

  const postComment = useCallback(async () => {
    if (detail === null || commentBody.trim() === '') return
    setCommenting(true)
    const message = commentBody
    const result = await runAction(
      () => callApi('comment', { project: detailProject, iid: detail.issue.iid, body: message }),
      t('commentPosted'),
    )
    setCommenting(false)
    if (result === null) return
    setCommentBody('')
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [commentBody, detail, detailProject, loadDetail, runAction, t])

  const changeLabel = useCallback(async (name: string, add: boolean) => {
    if (detail === null) return
    setLabelBusy(name)
    const result = await runAction(() => callApi<{ snapshot: Snapshot }>('update', {
      project: detailProject,
      iid: detail.issue.iid,
      patch: add ? { addLabels: [name] } : { removeLabels: [name] },
    }), t('saved'))
    setLabelBusy('')
    if (result === null) return
    applySnapshot(result.snapshot)
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [applySnapshot, detail, detailProject, loadDetail, runAction, t])

  const changeAssignee = useCallback(async (ids: number[]) => {
    if (detail === null) return
    const result = await runAction(() => callApi<{ snapshot: Snapshot }>('update', {
      project: detailProject,
      iid: detail.issue.iid,
      patch: { assigneeIds: ids },
    }), t('saved'))
    if (result === null) return
    applySnapshot(result.snapshot)
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [applySnapshot, detail, detailProject, loadDetail, runAction, t])

  const changeMilestone = useCallback(async (id: number) => {
    if (detail === null) return
    const result = await runAction(() => callApi<{ snapshot: Snapshot }>('update', {
      project: detailProject,
      iid: detail.issue.iid,
      patch: { milestoneId: id },
    }), t('saved'))
    if (result === null) return
    applySnapshot(result.snapshot)
    await loadDetail(detailProject, detail.issue.iid, true)
  }, [applySnapshot, detail, detailProject, loadDetail, runAction, t])

  const generatePrompt = useCallback(async () => {
    if (detail === null) return
    setGenerating(true)
    setActionError(null)
    try {
      const result = await callApi<{ prompt: string; context: PromptState['context'] }>('prompt', {
        project: detailProject,
        iid: detail.issue.iid,
        branch: promptState.branch,
        extra: promptState.extra,
      })
      setPromptState(current => ({ ...current, prompt: result.prompt, context: result.context }))
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setGenerating(false)
    }
  }, [detail, detailProject, promptState.branch, promptState.extra, t])

  const copy = useCallback(async (kind: 'prompt' | 'context') => {
    if (promptState.prompt === '') return
    const value = kind === 'prompt'
      ? promptState.prompt
      : JSON.stringify(promptState.context ?? {}, null, 2)
    const ok = await copyText(value)
    setNotice(ok ? t('copied') : t('copyFailed'))
  }, [promptState.context, promptState.prompt, t])

  const startSession = useCallback(async () => {
    if (promptState.prompt === '') {
      setActionError(t('promptRequired'))
      return
    }
    const { uiWorkspace, workspaceId } = resolveWorkspace(detailProject || projectPath)
    if (uiWorkspace === undefined) {
      setActionError(t('sessionFailed').replace('{message}', 'ctx.uiWorkspace'))
      return
    }
    if (workspaceId === undefined) {
      setActionError(t('sessionNoWorkspace'))
      return
    }
    setStarting(true)
    setActionError(null)
    setNotice(null)
    try {
      uiWorkspace.startSession(workspaceId, {
        prompt: promptState.prompt,
        whenDraftExists: 'append',
      })
      setNotice(t('sessionOpened'))
    } catch (failure) {
      setActionError(format(t, t('sessionFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setStarting(false)
    }
  }, [detailProject, projectPath, promptState.prompt, resolveWorkspace, t])

  const copyLink = useCallback(async () => {
    if (detail === null) return
    const ok = await copyText(detail.issue.webUrl)
    setNotice(ok ? t('copied') : t('copyFailed'))
  }, [detail, t])

  const openTask = useCallback((taskId: string) => {
    setSelectedTaskId(taskId)
    setTaskPromptExtra('')
    setTaskPrompt({ taskId, prompt: '', context: null })
  }, [])

  // Linked tasks for the open issue follow the selected issue and the toggle.
  useEffect(() => {
    const current = detail
    if (current === null) {
      setLinkedTasks([])
      setLinkedTasksError(null)
      return undefined
    }
    let cancelled = false
    setLinkedTasksBusy(true)
    setLinkedTasksError(null)
    const finishNavigation = (tasks: TaskSummary[]): void => {
      const target = linkedTasksTarget.current
      if (target?.project !== current.issue.project || target.iid !== current.issue.iid) return
      linkedTasksTarget.current = null
      if (tasks.length === 1) {
        openTask(tasks[0]!.id)
      } else {
        linkedTasksSectionRef.current?.scrollIntoView({ block: 'nearest' })
        linkedTasksSectionRef.current?.focus({ preventScroll: true })
      }
    }
    void (async () => {
      try {
        const result = await callApi<{ tasks: TaskSummary[] }>('issueTasks', {
          project: current.issue.project,
          iid: current.issue.iid,
          includeCompleted: linkedTasksShowDone,
        })
        if (cancelled) return
        setLinkedTasks(result.tasks)
        setExtraTasks(previous => {
          const next = { ...previous }
          for (const task of result.tasks) next[task.id] = task
          return next
        })
        finishNavigation(result.tasks)
      } catch (failure) {
        if (cancelled) return
        setLinkedTasksError(format(t, t('linkedTasksFailed'), {
          message: failure instanceof Error ? failure.message : String(failure),
        }))
        finishNavigation([])
      } finally {
        if (!cancelled) setLinkedTasksBusy(false)
      }
    })()
    return () => { cancelled = true }
  }, [detail, linkedTasksShowDone, openTask, t])

  /* ---------------- task actions ---------------- */

  const mergeTask = useCallback((task: TaskSummary) => {
    setExtraTasks(previous => ({ ...previous, [task.id]: task }))
  }, [])

  const taskPayload = (draft: TaskDraft) => ({
    title: draft.title,
    description: draft.description,
    listId: draft.listId,
    priority: draft.priority,
    dueAt: draft.dueDate === '' ? '' : new Date(`${draft.dueDate}T00:00:00`).toISOString(),
    allDay: draft.dueAllDay,
  })

  const submitTaskDialog = useCallback(async (draft: TaskDraft) => {
    if (taskDialog === null) return
    setTaskBusy('dialog')
    setTaskDialogError(null)
    try {
      if (taskDialog.mode === 'create') {
        const result = await callApi<{ task: TaskSummary; issue?: IssueSummary; snapshot: Snapshot }>('taskCreate', {
          ...taskPayload(draft),
          ...(draft.createIssue ? { createIssue: true, issueProject: draft.issueProject } : {}),
          ...(taskDialog.issue === null ? {} : taskDialog.issue),
        })
        applySnapshot(result.snapshot)
        mergeTask(result.task)
        setSelectedTaskId(result.task.id)
        setNotice(result.issue === undefined
          ? format(t, t('taskCreated'), { title: result.task.title })
          : format(t, t('taskCreatedWithIssue'), {
            title: result.task.title,
            ref: sourceLabel(result.issue),
          }))
      } else {
        const result = await callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskUpdate', {
          taskId: taskDialog.taskId,
          ...taskPayload(draft),
        })
        applySnapshot(result.snapshot)
        mergeTask(result.task)
        setNotice(t('taskSaved'))
      }
      refreshScope()
      setTaskDialog(null)
    } catch (failure) {
      setTaskDialogError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setTaskBusy('')
    }
  }, [applySnapshot, mergeTask, refreshScope, t, taskDialog])

  const runTaskAction = useCallback(async <T,>(
    taskId: string,
    operation: () => Promise<T>,
    successMessage?: string,
  ): Promise<T | null> => {
    setTaskBusy(taskId)
    setActionError(null)
    try {
      const result = await operation()
      if (successMessage !== undefined) setNotice(successMessage)
      return result
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
      return null
    } finally {
      setTaskBusy('')
    }
  }, [t])

  const setTaskStatus = useCallback(async (taskId: string, status: 0 | 1 | 3) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskStatus', {
      taskId,
      status,
    }), t('taskStatusChanged'))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction, t])

  const moreAgentHistory = useCallback(async () => {
    const result = await runTaskAction('agent-history', () => callApi<Snapshot>('agentHistoryMore'))
    if (result !== null) applySnapshot(result)
  }, [applySnapshot, runTaskAction])

  const completeAgentRun = useCallback(async (runId: string) => {
    const result = await runTaskAction(runId, () => callApi<{ snapshot: Snapshot }>('agentRunComplete', {
      runId,
    }))
    if (result !== null) applySnapshot(result.snapshot)
  }, [applySnapshot, runTaskAction])

  /**
   * Jump from a DSH card to the session it reports. A card outlives the session
   * it names, so the session list and the archive set decide whether navigation
   * is possible; a card that cannot be opened says why instead of doing nothing.
   */
  const openAgentSession = useCallback((run: AgentRunCard) => {
    const sessionId = run.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') return
    const sessions = service<SessionsService>('sessions')
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    if (sessions === undefined) {
      setActionError(t('agentSessionNoStore'))
      return
    }
    if (uiWorkspace === undefined) {
      setActionError(t('agentSessionNoNavigation'))
      return
    }
    const archived = service<WorkspacesService>('workspaces')?.list.getSnapshot().archivedSessionIds ?? []
    const list = sessions.list.getSnapshot()
    if (archived.includes(sessionId)) {
      setActionError(t('agentSessionArchived'))
      return
    }
    if (list.phase === 'pending') {
      setActionError(t('agentSessionLoading'))
      return
    }
    if (!list.ids.includes(sessionId)) {
      setActionError(t('agentSessionUnavailable'))
      return
    }
    try {
      uiWorkspace.openSession(sessionId)
      setActionError(null)
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [t])

  const completeTask = useCallback(async (taskId: string) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskComplete', {
      taskId,
    }), t('taskCompletedNotice'))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    if (selectedTaskId === taskId) setSelectedTaskId(null)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction, selectedTaskId, t])

  const reopenTask = useCallback(async (taskId: string) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskReopen', {
      taskId,
    }), t('taskReopenedNotice'))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction, t])

  const linkTask = useCallback(async (taskId: string, issue: IssueSummary) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskLink', {
      taskId,
      project: issue.project,
      iid: issue.iid,
    }), format(t, t('taskLinked'), { ref: sourceLabel({ project: issue.project, iid: issue.iid }) }))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    setIssuePickerTask(null)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction, t])

  const unlinkTask = useCallback(async (taskId: string) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskUnlink', {
      taskId,
    }), t('taskUnlinked'))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction, t])

  /* ---------------- checklist actions ---------------- */

  const toggleChecklistItem = useCallback(async (taskId: string, itemId: string, done: boolean) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskItemUpdate', {
      taskId,
      itemId,
      done,
    }))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction])

  const addChecklistItem = useCallback(async (taskId: string, title: string): Promise<boolean> => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskItemCreate', {
      taskId,
      title,
    }))
    if (result === null) return false
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
    return true
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction])

  const renameChecklistItem = useCallback(async (taskId: string, itemId: string, title: string): Promise<boolean> => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskItemUpdate', {
      taskId,
      itemId,
      title,
    }))
    if (result === null) return false
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
    return true
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction])

  const deleteChecklistItem = useCallback(async (taskId: string, itemId: string) => {
    const result = await runTaskAction(taskId, () => callApi<{ task: TaskSummary; snapshot: Snapshot }>('taskItemDelete', {
      taskId,
      itemId,
    }))
    if (result === null) return
    applySnapshot(result.snapshot)
    mergeTask(result.task)
    refreshScope()
  }, [applySnapshot, mergeTask, refreshScope, runTaskAction])

  /** The checklist writes for one task, handed to its card and its drawer. */
  const checklistFor = useCallback((taskId: string): ChecklistBinding => ({
    busy: taskBusy === taskId,
    onToggle: (itemId, done) => { void toggleChecklistItem(taskId, itemId, done) },
    onAdd: title => addChecklistItem(taskId, title),
    onRename: (itemId, title) => renameChecklistItem(taskId, itemId, title),
    onDelete: itemId => { void deleteChecklistItem(taskId, itemId) },
  }), [addChecklistItem, deleteChecklistItem, renameChecklistItem, taskBusy, toggleChecklistItem])

  const generateTaskPrompt = useCallback(async (taskId: string, branch: string) => {
    setTaskGenerating(true)
    setActionError(null)
    try {
      const result = await callApi<TaskPromptResult>('taskPrompt', {
        taskId,
        branch,
        extra: taskPromptExtra,
      })
      setTaskPrompt({ taskId, prompt: result.prompt, context: result.context })
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setTaskGenerating(false)
    }
  }, [t, taskPromptExtra])

  const startTaskSession = useCallback(async (task: TaskSummary, workspaceOverride: string) => {
    if (taskPrompt.taskId !== task.id || taskPrompt.prompt === '') {
      setActionError(t('taskPromptRequired'))
      return
    }
    const path = task.link?.project ?? ''
    const { uiWorkspace, workspaceId } = resolveWorkspace(path, workspaceOverride)
    if (uiWorkspace === undefined) {
      setActionError(t('sessionFailed').replace('{message}', 'ctx.uiWorkspace'))
      return
    }
    if (workspaceId === undefined) {
      setActionError(t('sessionNoWorkspace'))
      return
    }
    setTaskStarting(true)
    setActionError(null)
    try {
      uiWorkspace.startSession(workspaceId, {
        prompt: taskPrompt.prompt,
        whenDraftExists: 'append',
      })
      setNotice(t('taskSessionOpened'))
    } catch (failure) {
      setActionError(format(t, t('sessionFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setTaskStarting(false)
    }
  }, [resolveWorkspace, t, taskPrompt.prompt, taskPrompt.taskId])

  /** Save one smart list and select it on the board. */
  const saveSmartList = useCallback(async (draft: SmartListDraft) => {
    const existing = smartDialog?.smartList ?? null
    setSmartBusy(true)
    setSmartError(null)
    try {
      const result = await callApi<{ smartList: SmartListMeta; snapshot: Snapshot }>('smartListSave', {
        smartListId: existing?.id ?? '',
        name: draft.name,
        color: draft.color,
        sourceListIds: draft.sourceListIds,
        sourceGroupIds: draft.sourceGroupIds,
        filters: draft.filters,
      })
      applySnapshot(result.snapshot)
      setSmartDialog(null)
      setScope(smartScopeValue(result.smartList.id))
      setNotice(t('smartListSaved'))
    } catch (failure) {
      setSmartError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSmartBusy(false)
    }
  }, [applySnapshot, smartDialog, t])

  /** Delete the smart list the dialog is editing. */
  const deleteSmartList = useCallback(async () => {
    const existing = smartDialog?.smartList
    if (existing === null || existing === undefined) return
    setSmartBusy(true)
    setSmartError(null)
    try {
      const result = await callApi<{ snapshot: Snapshot }>('smartListDelete', { smartListId: existing.id })
      applySnapshot(result.snapshot)
      setSmartDialog(null)
      if (smartScopeId === existing.id) setScope('')
      setNotice(t('smartListDeleted'))
    } catch (failure) {
      setSmartError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSmartBusy(false)
    }
  }, [applySnapshot, smartDialog, smartScopeId, t])

  const copyTaskId = useCallback(async (taskId: string) => {
    const ok = await copyText(taskId)
    setNotice(ok ? t('taskCopied') : t('copyFailed'))
  }, [t])

  const copyTaskPrompt = useCallback(async (kind: 'prompt' | 'context') => {
    const value = kind === 'prompt' ? taskPrompt.prompt : JSON.stringify(taskPrompt.context ?? {}, null, 2)
    if (value === '') return
    const ok = await copyText(value)
    setNotice(ok ? t('copied') : t('copyFailed'))
  }, [t, taskPrompt.context, taskPrompt.prompt])

  /** Open the label picker for one issue, loading that project's labels. */
  const openLabelPicker = useCallback(async (issue: IssueSummary) => {
    setActionError(null)
    try {
      const meta = await callApi<Candidates>('meta', { project: issue.project })
      const known = new Set(issue.labels)
      setLabelPicker({
        project: issue.project,
        iid: issue.iid,
        labels: meta.labels.filter(label => !known.has(label.name)),
      })
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [t])

  const addLabelToIssue = useCallback(async (name: string) => {
    if (labelPicker === null) return
    try {
      const result = await callApi<{ snapshot: Snapshot }>('update', {
        project: labelPicker.project,
        iid: labelPicker.iid,
        patch: { addLabels: [name] },
      })
      applySnapshot(result.snapshot)
      setNotice(t('saved'))
      setLabelPicker(null)
      if (detail !== null && detail.issue.project === labelPicker.project && detail.issue.iid === labelPicker.iid) {
        await loadDetail(labelPicker.project, labelPicker.iid, true)
      }
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [applySnapshot, detail, labelPicker, loadDetail, t])

  /** Close or reopen one issue straight from its row menu. */
  const toggleIssueState = useCallback(async (issue: IssueSummary) => {
    const closing = issue.state !== 'closed'
    try {
      const result = await callApi<{ snapshot: Snapshot }>('update', {
        project: issue.project,
        iid: issue.iid,
        patch: { stateEvent: closing ? 'close' : 'reopen' },
      })
      applySnapshot(result.snapshot)
      setNotice(t('saved'))
      if (detail !== null && detail.issue.project === issue.project && detail.issue.iid === issue.iid) {
        await loadDetail(issue.project, issue.iid, true)
      }
    } catch (failure) {
      setActionError(format(t, t('errorPrefix'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [applySnapshot, detail, loadDetail, t])

  const createTaskForIssue = useCallback((issue: IssueSummary) => {
    setTaskDialog({ mode: 'create', issue: { project: issue.project, iid: issue.iid } })
    setTaskDialogError(null)
  }, [])

  /* ---------------- actions ---------------- */

  /** Read one action's recent runs, newest first. */
  const loadActionRuns = useCallback(async (actionId: string) => {
    try {
      const result = await callApi<{ runs: ActionRun[] }>('actionRuns', { actionId })
      setActionRuns(result.runs)
    } catch (failure) {
      setActionRunError(format(t, t('actionRunFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [t])

  /** Open one action; an in-flight run comes back with it. */
  const selectAction = useCallback((actionId: string) => {
    setSelectedActionId(actionId)
    setActionRunError(null)
    setActionRun(null)
    void loadActionRuns(actionId)
    const summary = actionList.find(action => action.id === actionId)
    if (summary?.activeRunId == null) return
    void (async () => {
      try {
        const result = await callApi<{ run: ActionRun }>('actionRunGet', { runId: summary.activeRunId })
        setActionRun(result.run)
      } catch (failure) {
        setActionRunError(format(t, t('actionRunFailed'), {
          message: failure instanceof Error ? failure.message : String(failure),
        }))
      }
    })()
  }, [actionList, loadActionRuns, t])

  /** Start one command action. */
  const startActionRun = useCallback(async (actionId: string) => {
    setActionBusy('run')
    setActionRunError(null)
    try {
      const result = await callApi<{ run: ActionRun; snapshot: Snapshot }>('actionRun', { actionId })
      setActionRun(result.run)
      if (result.snapshot !== undefined) applySnapshot(result.snapshot)
      void loadActionRuns(actionId)
    } catch (failure) {
      setActionRunError(format(t, t('actionStartFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setActionBusy('')
    }
  }, [applySnapshot, loadActionRuns, t])

  /** Release a run parked on a confirmation step. */
  const continueAction = useCallback(async (runId: string) => {
    setActionBusy('continue')
    setActionRunError(null)
    try {
      const result = await callApi<{ run: ActionRun }>('actionRunContinue', { runId })
      setActionRun(result.run)
    } catch (failure) {
      setActionRunError(format(t, t('actionConfirmFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setActionBusy('')
    }
  }, [t])

  /** Stop a running or waiting run. */
  const cancelAction = useCallback(async (runId: string) => {
    setActionBusy('cancel')
    setActionRunError(null)
    try {
      const result = await callApi<{ run: ActionRun }>('actionRunCancel', { runId })
      setActionRun(result.run)
      void refresh()
    } catch (failure) {
      setActionRunError(format(t, t('actionCancelFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    } finally {
      setActionBusy('')
    }
  }, [refresh, t])

  /** Show one past run of the selected action. */
  const selectActionRun = useCallback((runId: string) => {
    const known = actionRuns.find(entry => entry.id === runId)
    if (known !== undefined) {
      setActionRun(known)
      return
    }
    void (async () => {
      try {
        const result = await callApi<{ run: ActionRun }>('actionRunGet', { runId })
        setActionRun(result.run)
      } catch (failure) {
        setActionRunError(format(t, t('actionRunFailed'), {
          message: failure instanceof Error ? failure.message : String(failure),
        }))
      }
    })()
  }, [actionRuns, t])

  /** Open a session action as a draft in its workspace. */
  const openActionSession = useCallback((action: ActionSummary) => {
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    if (uiWorkspace === undefined) {
      setActionRunError(t('askNoSession'))
      return
    }
    if (action.resolvedWorkspaceId === '' || action.workspacePath === '') {
      setActionRunError(action.workspaceError ?? t('sessionNoWorkspace'))
      return
    }
    try {
      uiWorkspace.startSession(action.resolvedWorkspaceId, {
        prompt: action.prompt,
        whenDraftExists: 'append',
        ...(action.agentPreset === '' ? {} : { agentPreset: action.agentPreset }),
      })
      setActionRunError(null)
      setNotice(t('actionSessionOpened'))
    } catch (failure) {
      setActionRunError(format(t, t('sessionFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [t])

  /** Draft a new action with the assistant in the default workspace. */
  const createActionWithAssistant = useCallback(() => {
    const uiWorkspace = service<WorkspaceService>('uiWorkspace')
    if (uiWorkspace === undefined) {
      setActionRunError(t('askNoSession'))
      return
    }
    const workspaceId = snapshot?.defaultWorkspaceId ?? ''
    if (workspaceId === '') {
      setActionRunError(t('askNoWorkspace'))
      return
    }
    try {
      uiWorkspace.startSession(workspaceId, { prompt: t('actionCreatePrompt'), whenDraftExists: 'append' })
      setActionRunError(null)
      setNotice(t('actionCreateOpened'))
    } catch (failure) {
      setActionRunError(format(t, t('sessionFailed'), {
        message: failure instanceof Error ? failure.message : String(failure),
      }))
    }
  }, [snapshot?.defaultWorkspaceId, t])

  // Poll the open run while it is in flight, so the log grows in place.
  const actionRunId = actionRun?.id ?? ''
  const actionRunStatus = actionRun?.status ?? ''
  useEffect(() => {
    if (actionRunId === '' || (actionRunStatus !== 'running' && actionRunStatus !== 'waiting')) return undefined
    let cancelled = false
    let failures = 0
    const timer = setInterval(() => {
      void (async () => {
        try {
          const result = await callApi<{ run: ActionRun }>('actionRunGet', { runId: actionRunId })
          if (cancelled) return
          failures = 0
          setActionRun(result.run)
          if (result.run.status !== 'running' && result.run.status !== 'waiting') {
            void refresh()
            void loadActionRuns(result.run.actionId)
          }
        } catch (failure) {
          if (cancelled) return
          failures += 1
          setActionRunError(format(t, t('actionRunFailed'), {
            message: failure instanceof Error ? failure.message : String(failure),
          }))
          // A Host restart forgets the run; stop polling instead of asking
          // forever for a record that no longer exists.
          if (failures >= 3) {
            clearInterval(timer)
            setActionRun(null)
          }
        }
      })()
    }, 1000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [actionRunId, actionRunStatus, loadActionRuns, refresh, t])

  // The action list is created by the assistant in another surface; refresh it
  // while this tab is open so a new action appears without a manual reload.
  useEffect(() => {
    if (view !== 'actions') return undefined
    const timer = setInterval(() => { void refresh() }, 5000)
    return () => clearInterval(timer)
  }, [refresh, view])

  // Selecting an action in the snapshot (e.g. after a reload) keeps the panel.
  useEffect(() => {
    if (view !== 'actions') return
    if (selectedActionId === null && actionList.length > 0) setSelectedActionId(actionList[0]?.id ?? null)
    if (selectedActionId !== null && !actionList.some(action => action.id === selectedActionId)) {
      setSelectedActionId(actionList[0]?.id ?? null)
      setActionRun(null)
    }
  }, [actionList, selectedActionId, view])

  /* ---------------- derived view data ---------------- */

  const filteredTasks = useMemo(() => {
    const needle = tasksSearch.trim().toLowerCase()
    return boardTasks.filter((task) => {
      // The board only has workflow columns for unfinished tasks.
      if (task.status === 2) return false
      if (needle === '') return true
      return `${task.title} ${task.description}`.toLowerCase().includes(needle)
        || task.items.some(item => item.title.toLowerCase().includes(needle))
        || (task.link === null ? false : `${task.link.project}#${task.link.iid}`.toLowerCase().includes(needle))
    })
  }, [boardTasks, tasksSearch])

  const columns = useMemo(() => TASK_COLUMNS.map(column => ({
    ...column,
    tasks: filteredTasks.filter(task => task.status === column.status),
  })), [filteredTasks])

  const selectedTask = selectedTaskId === null ? null : (allTaskById.get(selectedTaskId) ?? null)
  const taskDialogInitial: TaskDraft = useMemo(() => {
    if (taskDialog === null) {
      return {
        title: '',
        description: '',
        listId: snapshot?.todoSettings?.list ?? '',
        priority: snapshot?.todoSettings?.priority ?? 'none',
        dueDate: '',
        dueAllDay: true,
        createIssue: false,
        issueProject: '',
      }
    }
    if (taskDialog.mode === 'create') {
      const issue = taskDialog.issue === null
        ? null
        : issueOfLink(taskDialog.issue.project, taskDialog.issue.iid)
      return {
        title: issue?.title ?? '',
        description: '',
        listId: taskDialog.issue === null ? defaultTaskList : (snapshot?.todoSettings?.list ?? ''),
        priority: defaultTaskPriority,
        dueDate: issue?.dueDate ?? '',
        dueAllDay: true,
        // A task created from an issue already has its GitLab side.
        createIssue: false,
        issueProject: taskDialog.issue === null ? defaultIssueProject : '',
      }
    }
    const task = allTaskById.get(taskDialog.taskId)
    return {
      title: task?.title ?? '',
      description: task?.description ?? '',
      listId: task?.listId ?? '',
      priority: task?.priority === 5 ? 'high' : task?.priority === 3 ? 'medium' : task?.priority === 1 ? 'low' : 'none',
      dueDate: task?.dueAt === null || task?.dueAt === undefined ? '' : dateText(task.dueAt),
      dueAllDay: task?.isAllDay ?? true,
      createIssue: false,
      issueProject: '',
    }
  }, [allTaskById, defaultIssueProject, defaultTaskList, defaultTaskPriority, issueOfLink, snapshot?.todoSettings?.list, taskDialog])

  const taskDialogIssue = taskDialog?.mode === 'create' && taskDialog.issue !== null
    ? issueOfLink(taskDialog.issue.project, taskDialog.issue.iid)
    : null
  const taskDialogExisting = taskDialog?.mode === 'create' && taskDialog.issue !== null
    ? (taskCountByIssue.get(`${taskDialog.issue.project}#${taskDialog.issue.iid}`) ?? 0)
    : 0

  /* ---------------- render ---------------- */

  if (loading && snapshot === null) {
    return (
      <div className="tb-page">
        <style>{pageCss}</style>
        <div className="tb-empty"><span>{t('loading')}</span></div>
      </div>
    )
  }

  const viewSwitch = (
    <div className="tb-view-switch" role="tablist" aria-label={t('panel')}>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'tasks'}
        className={`tb-btn${view === 'tasks' ? ' tb-btn--primary' : ''}`}
        onClick={() => setView('tasks')}
      >
        {t('tabTasks')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'agents'}
        className={`tb-btn${view === 'agents' ? ' tb-btn--primary' : ''}`}
        onClick={() => setView('agents')}
      >
        {t('tabAgents')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'issues'}
        className={`tb-btn${view === 'issues' ? ' tb-btn--primary' : ''}`}
        onClick={() => setView('issues')}
      >
        {t('tabIssues')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'actions'}
        className={`tb-btn${view === 'actions' ? ' tb-btn--primary' : ''}`}
        onClick={() => setView('actions')}
      >
        {t('tabActions')}
      </button>
    </div>
  )

  const chatting = boardSession !== null && !chatCollapsed
  const openSmartListDialog = (smartList: SmartListMeta | null): void => {
    setSmartDialog({ smartList })
    setSmartError(null)
  }

  const taskRefreshButton = (
    <RefreshButton t={t} label={view === 'agents' ? t('refresh') : t('taskRefresh')} busy={syncingTasks} disabled={todoDisabled} onRefresh={refreshTasks} />
  )

  const taskControls = (
    <>
      <input
        className="tb-input"
        type="search"
        value={tasksSearch}
        placeholder={t('searchPlaceholder')}
        aria-label={t('search')}
        onChange={event => setTasksSearch(event.target.value)}
      />
      <ScopePicker
        t={t}
        value={scope}
        lists={lists}
        groups={listGroups}
        smartLists={smartLists}
        disabled={todoDisabled}
        onChange={setScope}
      />
      <div className="tb-task-toolbar-actions">
        {taskRefreshButton}
        <button
          type="button"
          className="tb-btn"
          disabled={todoDisabled || taskBusy !== ''}
          onClick={() => {
            setTaskDialog({ mode: 'create', issue: null })
            setTaskDialogError(null)
          }}
        >
          {t('newTask')}
        </button>
        {!todoDisabled && (
          <Menu
            label="⋯"
            ariaLabel={t('rowMore')}
            items={[
              { key: 'new', label: t('smartListNew'), onSelect: () => openSmartListDialog(null) },
              ...(selectedSmartList === null ? [] : [
                { key: 'edit', label: t('smartListEdit'), onSelect: () => openSmartListDialog(selectedSmartList) },
              ]),
            ]}
          />
        )}
      </div>
    </>
  )

  const issueRefreshButton = (
    <RefreshButton
      t={t}
      busy={syncing || filterLoading}
      disabled={activeFilterId === '' && projects.length === 0 && allIssues.length === 0}
      onRefresh={() => activeFilterId === '' ? sync() : runIssueFilter(activeFilterId)}
    />
  )
  const issueControls = (
    <>
      <FilterPicker
        t={t}
        value={issueFilterScope}
        filters={savedFilters}
        disabled={snapshot === null || filterLoading}
        onChange={pickIssueFilter}
        onCreate={() => { setFilterDialog({ filter: null }); setFilterError(null) }}
      />
      {projectChoices.length > 1
        ? (
            <select
              className="tb-select"
              value={projectPath}
              aria-label={t('project')}
              onChange={event => setFilters(current => ({ ...current, project: event.target.value }))}
            >
              <option value="">{format(t, t('allProjects'), { count: projectChoices.length })}</option>
              {projectChoices.map(project => <option key={project.path} value={project.path}>{project.path}</option>)}
            </select>
          )
        : null}
      <select
        className="tb-select"
        value={filters.state === '' ? 'opened' : filters.state}
        aria-label={t('state')}
        onChange={event => setFilters(current => ({ ...current, state: event.target.value }))}
      >
        <option value="opened">{t('statusOpen')}</option>
        <option value="closed">{t('statusClosed')}</option>
        <option value="all">{`${t('statusOpen')} / ${t('statusClosed')}`}</option>
      </select>
      <input
        className="tb-input"
        type="search"
        value={filters.search}
        placeholder={t('searchPlaceholder')}
        aria-label={t('search')}
        onChange={event => setFilters(current => ({ ...current, search: event.target.value }))}
      />
      <label className="tb-toggle">
        <input
          type="checkbox"
          checked={mineOnly}
          disabled={savingScope}
          onChange={(event) => { void setMineOnly(event.target.checked) }}
        />
        <span>{t('onlyMine')}</span>
      </label>
      {!mineOnly && assigneeOptions.length > 0
        ? (
            <select
              className="tb-select"
              value={filters.assignee}
              aria-label={t('assignee')}
              onChange={event => setFilters(current => ({ ...current, assignee: event.target.value }))}
            >
              <option value="">{t('allAssignees')}</option>
              {assigneeOptions.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          )
        : null}
      <div className="tb-issue-toolbar-actions">
        {issueRefreshButton}
        <span className="tb-hint">
          {typeof snapshot?.syncedAt === 'number' ? ageText(snapshot.syncedAt, t) : t('updatedNever')}
        </span>
        <button
          type="button"
          className="tb-btn"
          aria-label={t('issueMoreLabel')}
          title={t('filterManagerTitle')}
          aria-haspopup="dialog"
          aria-expanded={manageOpen}
          disabled={snapshot === null}
          onClick={() => { setManageOpen(true); setManageError(null) }}
        >
          {t('issueMore')}
        </button>
      </div>
    </>
  )

  const actionControls = (
    <>
      <button type="button" className="tb-btn tb-btn--primary" onClick={createActionWithAssistant}>
        {t('actionNew')}
      </button>
      <RefreshButton t={t} onRefresh={refresh} />
    </>
  )

  const collapseArrow = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  )

  const header = (
    <div className="tb-head">
      <h1 className="tb-title">{t('panel')}</h1>
      {viewSwitch}
      {view === 'agents' && taskRefreshButton}
      <div className="tb-spacer" />
      {chatList.length === 0
        ? null
        : (
            <select
              className="tb-select tb-chat-picker"
              aria-label={t('chatPick')}
              value={boardSession === null || chatCollapsed ? '' : boardSession.sessionId}
              onChange={(event) => {
                const chosen = event.target.value
                if (chosen === '') setChatCollapsed(true)
                else switchConversation(chosen)
              }}
            >
              <option value="">{format(t, t('chatPickCount'), { count: chatList.length })}</option>
              {chatList.map(entry => <option key={entry.sessionId} value={entry.sessionId}>{entry.title}</option>)}
            </select>
          )}
      <button
        type="button"
        className={chatting ? 'tb-btn tb-btn--ghost tb-icon-btn tb-chat-control' : 'tb-btn tb-ask-btn'}
        aria-label={t(chatting ? 'chatBack' : 'askAssistant')}
        title={chatting ? t('chatBack') : undefined}
        disabled={openingChat}
        aria-expanded={chatting}
        aria-controls={chatting ? 'tb-assistant-panel' : undefined}
        onClick={() => {
          if (chatting) setChatCollapsed(true)
          else void openAssistant()
        }}
      >
        {chatting ? collapseArrow : t('askAssistant')}
      </button>
      {view !== 'agents' && (
        <div className="tb-toolbar">
          {view === 'tasks' ? taskControls : view === 'issues' ? issueControls : actionControls}
        </div>
      )}
    </div>
  )

  const banners: ReactNode[] = []
  if (error !== null) {
    banners.push(
      <Banner
        key="unreachable"
        tone="error"
        action={<button type="button" className="tb-btn" onClick={() => { void refresh() }}>{t('retry')}</button>}
      >
        {`${t('unreachableTitle')} — ${t('unreachableBody')} (${error})`}
      </Banner>,
    )
  }
  if (typeof snapshot?.todoError === 'string' && snapshot.todoError !== '') {
    banners.push(
      <Banner
        key="todo-error"
        tone="error"
        action={<button type="button" className="tb-btn" disabled={syncingTasks} onClick={refreshTasks}>{t('taskRetry')}</button>}
      >
        {format(t, t('taskUnavailableBody'), { message: snapshot.todoError })}
      </Banner>,
    )
  }
  if (todoDisabled) {
    banners.push(
      <Banner key="todo-disabled" tone="warn">{`${t('taskDisabled')} — ${t('taskDisabledBody')}`}</Banner>,
    )
  }
  if (typeof snapshot?.error === 'string' && snapshot.error !== '') {
    banners.push(
      <Banner
        key="sync-error"
        tone="error"
        action={<button type="button" className="tb-btn" onClick={() => { void sync(projectPath) }}>{t('retrySync')}</button>}
      >
        {format(t, t('syncFailed'), { message: snapshot.error })}
      </Banner>,
    )
  }
  if (actionError !== null) {
    banners.push(<Banner key="action-error" tone="error">{actionError}</Banner>)
  }
  if (notice !== null) {
    banners.push(<Banner key="notice">{notice}</Banner>)
  }

  const chatPanel = chatting
    ? (
        <div className="tb-chat" id="tb-assistant-panel" data-board-chat="">
          <div className="tb-chat-head">
            <button
              type="button"
              className="tb-btn tb-btn--ghost tb-icon-btn tb-chat-control tb-chat-back"
              aria-label={t('chatBack')}
              title={t('chatBack')}
              onClick={() => setChatCollapsed(true)}
            >
              {collapseArrow}
            </button>
            <span className="tb-chat-title">{t('chatTitle')}</span>
            <button
              type="button"
              className="tb-btn tb-btn--ghost tb-icon-btn tb-chat-control tb-chat-end"
              aria-label={t(endingChat ? 'chatEnding' : 'chatEnd')}
              title={t(endingChat ? 'chatEnding' : 'chatEndHint')}
              aria-busy={endingChat}
              disabled={endingChat}
              onClick={() => { void endConversation() }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="5" rx="1" />
                <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-9 4h4" />
              </svg>
            </button>
          </div>
          {props.SessionProvider === undefined
            ? <div className="tb-empty"><span>{t('chatUnavailable')}</span></div>
            : (
                <props.SessionProvider session={boardSession?.reference}>
                  <div className="tb-chat-body">
                    {typeof props.renderSlot === 'function'
                      ? props.renderSlot('task-board.chat', {})
                      : <span>{t('chatUnavailable')}</span>}
                  </div>
                </props.SessionProvider>
              )}
        </div>
      )
    : null

  const draggedTask = filteredTasks.find(task => task.id === draggedTaskId)

  const endTaskDrag = () => {
    setDraggedTaskId('')
    setDropStatus(null)
  }

  const startTaskDrag = (event: DragEvent, task: TaskSummary) => {
    if (taskBusy !== '') {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-task-board-id', task.id)
    const card = event.currentTarget.closest('.tb-task')
    if (card !== null) event.dataTransfer.setDragImage(card, 12, 16)
    setDraggedTaskId(task.id)
  }

  const canDropTask = (status: 0 | 1 | 3) => (
    draggedTask !== undefined && draggedTask.status !== status && taskBusy === ''
  )

  const taskBoard = (
    <div className="tb-board-wrap">
      {todoDisabled
        ? (
            <div className="tb-empty">
              <span className="tb-empty-title">{t('taskDisabled')}</span>
              <span>{t('taskDisabledBody')}</span>
            </div>
          )
        : (
            <>
              {selectedSmartList === null
                ? null
                : <p className="tb-hint" aria-live="polite">{selectedSmartList.name}</p>}
              <div className="tb-board">
                {columns.map(column => (
                  <section
                    key={column.status}
                    className={`tb-col${canDropTask(column.status) ? ' is-drop-target' : ''}${dropStatus === column.status && canDropTask(column.status) ? ' is-drag-over' : ''}`}
                    data-status={column.status}
                    aria-label={t(column.key)}
                    onDragOver={event => {
                      if (!canDropTask(column.status)) return
                      event.preventDefault()
                      event.dataTransfer.dropEffect = 'move'
                      setDropStatus(column.status)
                    }}
                    onDragLeave={event => {
                      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                        setDropStatus(current => current === column.status ? null : current)
                      }
                    }}
                    onDrop={event => {
                      if (draggedTaskId === '') return
                      event.preventDefault()
                      const taskId = event.dataTransfer.getData('application/x-task-board-id')
                      endTaskDrag()
                      if (taskId !== draggedTaskId || !canDropTask(column.status)) return
                      void setTaskStatus(taskId, column.status)
                    }}
                  >
                    <h2 className="tb-col-title">
                      <span>{t(column.key)}</span>
                      <span className="tb-col-count">{column.tasks.length}</span>
                    </h2>
                    <div className="tb-col-body">
                      {column.tasks.length === 0
                        ? <p className="tb-col-empty">{t(canDropTask(column.status) ? 'taskDropHere' : 'taskColumnEmpty')}</p>
                        : column.tasks.map(task => (
                            <TaskCard
                              key={task.id}
                              t={t}
                              task={task}
                              issue={issueOfTask(task)}
                              lists={lists}
                              busy={taskBusy === task.id}
                              selected={selectedTaskId === task.id}
                              dragging={draggedTaskId === task.id}
                              checklist={checklistFor(task.id)}
                              onDragStart={event => startTaskDrag(event, task)}
                              onDragEnd={endTaskDrag}
                              onSelect={() => openTask(task.id)}
                              onStatus={(status) => { void setTaskStatus(task.id, status) }}
                              onComplete={() => { void completeTask(task.id) }}
                              onCopyId={() => { void copyTaskId(task.id) }}
                              onLink={() => setIssuePickerTask(task.id)}
                              onUnlink={() => { void unlinkTask(task.id) }}
                            />
                          ))}
                    </div>
                  </section>
                ))}
              </div>
              {boardTasks.length === 0
                ? (
                    <div className="tb-empty">
                      <span className="tb-empty-title">{t('taskEmpty')}</span>
                      <span>{t('taskEmptyBody')}</span>
                    </div>
                  )
                : null}
              {smartScopeId === '' && listScopeName === '' && snapshot?.taskTruncated === true
                ? <p className="tb-hint">{format(t, t('taskTruncated'), { count: boardTasks.length })}</p>
                : null}
              {smartLoading ? <p className="tb-hint">{t('smartListLoading')}</p> : null}
            </>
          )}
    </div>
  )

  const issueListColumn = (
    <div className="tb-list">
      <p className="tb-list-summary" aria-live="polite">
        {format(t, t('listHeader'), { count: visibleIssues.length })}
      </p>
      {activeFilterRun !== null
        ? (
            <p className="tb-hint">
              {activeFilterRun.truncated
                ? format(t, t('filterTruncated'), { count: visibleIssues.length })
                : format(t, t('filterActive'), { name: activeFilterRun.name })}
            </p>
          )
        : null}
      {visibleIssues.length === 0
        ? (
            <div className="tb-empty">
              <span className="tb-empty-title">
                {activeFilterRun !== null ? t('filterNoMatch') : t('emptyTitle')}
              </span>
              <span>{activeFilterRun !== null ? '' : t('emptyBody')}</span>
              {/* The hint says the conditions can be changed; this is where. */}
              {activeFilterRun !== null && activeFilterId !== ''
                ? (
                    <button
                      type="button"
                      className="tb-btn"
                      onClick={() => {
                        // Only a saved filter reaches this branch: an ad-hoc run
                        // has no definition to open in the editor.
                        const current = savedFilters.find(filter => filter.id === activeFilterId) ?? null
                        setFilterDialog({ filter: current })
                        setFilterError(null)
                      }}
                    >
                      {t('filterEdit')}
                    </button>
                  )
                : null}
            </div>
          )
        : (
            <div role="list">
              {visibleIssues.map(issue => (
                <div key={`${issue.project}#${issue.iid}`} role="listitem">
                  <IssueRow
                    t={t}
                    issue={issue}
                    selected={activeIssue?.project === issue.project && activeIssue.iid === issue.iid}
                    taskCount={snapshot?.linkedTaskCounts?.[`${issue.project}#${issue.iid}`]
                      ?? taskCountByIssue.get(`${issue.project}#${issue.iid}`) ?? 0}
                    onSelect={() => { void selectIssue(issue) }}
                    onOpenLinkedTasks={() => { void selectIssue(issue, true) }}
                    onCreateTask={() => createTaskForIssue(issue)}
                    onAddLabel={() => { void openLabelPicker(issue) }}
                    onToggleState={() => { void toggleIssueState(issue) }}
                    onCopyLink={() => {
                      void copyText(issue.webUrl).then(ok => setNotice(ok ? t('copied') : t('copyFailed')))
                    }}
                  />
                </div>
              ))}
            </div>
          )}
      {snapshot?.truncated === true
        ? <p className="tb-hint">{format(t, t('truncated'), { count: allIssues.length })}</p>
        : null}
    </div>
  )

  const workspaceChoices = workspaceItems.map(item => ({
    workspaceId: item.workspaceId,
    label: item.title === item.path ? item.path : `${item.title} — ${item.path}`,
  }))

  // On a phone the detail fills the screen, so this is the only way back to the
  // list; above the phone breakpoint the two columns sit together and the
  // control is hidden.
  const closeIssueDetail = (): void => {
    setSelected(null)
    setActiveIssue(null)
    setDetail(null)
    setDetailError(null)
    setEditor(null)
  }

  const issueDetailColumn = (
    <div className="tb-detail">
      <div className="tb-detail-phone-head">
        <button type="button" className="tb-btn tb-btn--ghost tb-detail-back" onClick={closeIssueDetail}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 6-6 6 6 6" />
          </svg>
          {t('issueBack')}
        </button>
      </div>
      <IssueDetail
        t={t}
        detail={detail}
        detailError={detailError}
        detailLoading={detailLoading}
        editor={editor}
        editForm={editForm}
        saving={saving}
        stateBusy={stateBusy}
        commentBody={commentBody}
        commenting={commenting}
        candidates={candidates}
        labelBusy={labelBusy}
        promptState={promptState}
        busy={{ generating, starting }}
        workspace={{
          choices: workspaceChoices,
          value: chosenWorkspace !== '' ? chosenWorkspace : (activeProject?.workspaceId ?? ''),
          onChange: (value) => { setChosenWorkspace(value) },
        }}
        setEditForm={setEditForm}
        setEditor={setEditor}
        setCommentBody={setCommentBody}
        setPromptState={setPromptState}
        onSaveEdit={saveEdit}
        onToggleState={toggleState}
        onPostComment={postComment}
        onChangeLabel={changeLabel}
        onChangeAssignee={changeAssignee}
        onChangeMilestone={changeMilestone}
        onGenerate={generatePrompt}
        onCopy={copy}
        onStartSession={startSession}
        onCopyLink={copyLink}
        onBranchChange={value => setPromptState(current => ({ ...current, branch: value }))}
        onExtraChange={value => setPromptState(current => ({ ...current, extra: value }))}
        onReload={() => { void loadDetail(detailProject || projectPath, detail?.issue?.iid ?? selected, true) }}
        linkedTasks={linkedTasks}
        linkedTasksSectionRef={linkedTasksSectionRef}
        linkedTasksBusy={linkedTasksBusy}
        linkedTasksError={linkedTasksError}
        linkedTasksShowDone={linkedTasksShowDone}
        onToggleLinkedTasksDone={() => setLinkedTasksShowDone(value => !value)}
        onCreateTask={() => {
          if (detail !== null) createTaskForIssue(detail.issue)
        }}
        onOpenTask={openTask}
      />
    </div>
  )

  const tasksBody = (
    <div className={chatting ? 'tb-body tb-body--tasks is-chatting' : 'tb-body tb-body--tasks'}>
      {taskBoard}
      {chatPanel}
    </div>
  )

  const agentsBody = (
    <div className={chatting ? 'tb-body tb-body--tasks is-chatting' : 'tb-body tb-body--tasks'}>
      {!todoDisabled && (
        <AgentBoard t={t} runs={snapshot?.agentRuns ?? []} error={snapshot?.agentRunsError ?? null}
          busyId={taskBusy} onComplete={completeAgentRun} onOpenSession={openAgentSession}
          hasMore={snapshot?.agentHistoryHasMore === true}
          onLoadMore={moreAgentHistory} />
      )}
      {chatPanel}
    </div>
  )

  const actionsBody = (
    <div className={chatting ? 'tb-action-shell is-chatting' : 'tb-action-shell'}>
      <ActionsView
        t={t}
        actions={actionList}
        selectedId={selectedActionId}
        onSelect={selectAction}
        run={actionRun}
        runs={actionRuns}
        busy={actionBusy}
        error={actionRunError}
        onCreate={createActionWithAssistant}
        onRun={(actionId) => { void startActionRun(actionId) }}
        onContinue={(runId) => { void continueAction(runId) }}
        onCancel={(runId) => { void cancelAction(runId) }}
        onOpenSession={openActionSession}
        onSelectRun={selectActionRun}
      />
      {chatPanel}
    </div>
  )

  const issuesBody = (
    <div className={chatting ? 'tb-body tb-body--issues tb-body--chat' : 'tb-body tb-body--issues'}>
      {issueListColumn}
      {issueDetailColumn}
      {chatPanel}
    </div>
  )

  return (
    <div className={`tb-page${chatting ? ' is-chatting' : ''}${view === 'issues' && activeIssue !== null ? ' is-detail-open' : ''}`}>
      <style>{pageCss}</style>
      {header}
      {banners}
      {view === 'tasks' ? tasksBody : view === 'agents' ? agentsBody : view === 'issues' ? issuesBody : actionsBody}

      {selectedTask === null
        ? null
        : (
            <TaskDetailPanel
              key={JSON.stringify([selectedTask.id, selectedTask.link?.project])}
              t={t}
              task={selectedTask}
              issue={issueOfTask(selectedTask)}
              lists={lists}
              busy={taskBusy === selectedTask.id}
              checklist={checklistFor(selectedTask.id)}
              prompt={taskPrompt.taskId === selectedTask.id
                ? { prompt: taskPrompt.prompt, context: taskPrompt.context }
                : { prompt: '', context: null }}
              generating={taskGenerating}
              starting={taskStarting}
              extra={taskPromptExtra}
              workspaceProjects={projects}
              workspaceChoices={workspaceChoices}
              onExtraChange={setTaskPromptExtra}
              onClose={() => setSelectedTaskId(null)}
              onStatus={(status) => { void setTaskStatus(selectedTask.id, status) }}
              onComplete={() => { void completeTask(selectedTask.id) }}
              onReopen={() => { void reopenTask(selectedTask.id) }}
              onEdit={() => {
                setTaskDialog({ mode: 'edit', taskId: selectedTask.id })
                setTaskDialogError(null)
              }}
              onLink={() => setIssuePickerTask(selectedTask.id)}
              onUnlink={() => { void unlinkTask(selectedTask.id) }}
              onCopyId={() => { void copyTaskId(selectedTask.id) }}
              onGenerate={branch => { void generateTaskPrompt(selectedTask.id, branch) }}
              onCopy={(kind) => { void copyTaskPrompt(kind) }}
              onStartSession={workspaceId => { void startTaskSession(selectedTask, workspaceId) }}
            />
          )}

      {taskDialog === null
        ? null
        : (
            <TaskDialog
              t={t}
              mode={taskDialog.mode}
              initial={taskDialogInitial}
              lists={lists}
              sourceLabel={taskDialogIssue === null
                ? null
                : sourceLabel({ project: taskDialogIssue.project, iid: taskDialogIssue.iid })}
              existingCount={taskDialogExisting}
              projects={issueProjectPaths}
              busy={taskBusy === 'dialog'}
              error={taskDialogError}
              onSubmit={(draft) => { void submitTaskDialog(draft) }}
              onClose={() => { setTaskDialog(null); setTaskDialogError(null) }}
            />
          )}

      {issuePickerTask === null
        ? null
        : (
            <IssuePicker
              t={t}
              issues={allIssues}
              onPick={issue => { void linkTask(issuePickerTask, issue) }}
              onClose={() => setIssuePickerTask(null)}
            />
          )}

      {smartDialog === null
        ? null
        : (
            <SmartListDialog
              t={t}
              lists={lists}
              groups={listGroups}
              tags={tags}
              smartList={smartDialog.smartList}
              busy={smartBusy}
              error={smartError}
              onSave={(draft) => { void saveSmartList(draft) }}
              onDelete={() => { void deleteSmartList() }}
              onClose={() => { setSmartDialog(null); setSmartError(null) }}
            />
          )}

      {manageOpen
        ? (
            <FilterManagerDialog
              t={t}
              filters={savedFilters}
              activeId={activeFilterId}
              busy={filterBusy || filterLoading}
              error={manageError}
              onUse={(filterId) => {
                setManageOpen(false)
                setManageError(null)
                pickIssueFilter(filterId === '' ? '' : filterScopeValue(filterId))
              }}
              onCreate={() => { setManageOpen(false); setFilterDialog({ filter: null }); setFilterError(null) }}
              onEdit={(filter) => { setManageOpen(false); setFilterDialog({ filter }); setFilterError(null) }}
              onDelete={(filter) => { void deleteIssueFilter(filter.id, true) }}
              onClose={() => { setManageOpen(false); setManageError(null) }}
            />
          )
        : null}

      {filterDialog === null
        ? null
        : (
            <IssueFilterDialog
              t={t}
              filter={filterDialog.filter}
              scopeIsAll={snapshot?.scope === 'all'}
              projects={projects.map(project => project.path)}
              labelCandidates={filterCandidates.labels}
              milestoneCandidates={filterCandidates.milestones}
              memberCandidates={filterCandidates.members}
              busy={filterBusy}
              error={filterError}
              onSave={(draft) => { void saveIssueFilter(draft) }}
              onDelete={() => {
                const id = filterDialog.filter?.id
                if (id !== undefined) void deleteIssueFilter(id)
              }}
              onClose={() => { setFilterDialog(null); setFilterError(null) }}
            />
          )}

      {labelPicker === null
        ? null
        : (
            <div
              className="tb-dialog-backdrop"
              role="presentation"
              onClick={(event) => { if (event.target === event.currentTarget) setLabelPicker(null) }}
            >
              <div className="tb-dialog" role="dialog" aria-modal="true" aria-label={t('labelPickerTitle')}>
                <div className="tb-dialog-head">
                  <h2 className="tb-dialog-title">{t('labelPickerTitle')}</h2>
                  <button type="button" className="tb-btn tb-btn--ghost" aria-label={t('taskCancel')} onClick={() => setLabelPicker(null)}>×</button>
                </div>
                <p className="tb-dialog-hint">{t('labelPickerHint')}</p>
                {labelPicker.labels.length === 0
                  ? <p className="tb-hint">{t('labelPickerEmpty')}</p>
                  : (
                      <div className="tb-picker-list">
                        {labelPicker.labels.map(label => (
                          <button
                            key={label.name}
                            type="button"
                            className="tb-picker-item"
                            onClick={() => { void addLabelToIssue(label.name) }}
                          >
                            <span className="tb-picker-title">{label.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
              </div>
            </div>
          )}
    </div>
  )
}

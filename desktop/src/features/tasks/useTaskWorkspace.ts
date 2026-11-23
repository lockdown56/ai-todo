import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "@/api";
import { queryKeys } from "@/query";
import type {
  CreateTaskInput,
  ListGroup,
  Task,
  TaskList,
  TaskPatch,
  TaskSort,
  TaskView,
} from "@/types";
import { useDebouncedValue, useWindowWidth } from "@/lib/hooks";
import {
  invalidateSmartListTasks,
  invalidateTaskData,
  updateTaskListCache,
  insertTaskAfter,
  insertTaskIntoListCache,
  removeTaskFromCache,
} from "@/lib/query-utils";
import {
  getSelectedTaskId,
  getTaskSort,
  setLastWorkspaceRoute,
  setSelectedTaskId,
  setTaskSort,
} from "@/lib/workspace-preferences";
import { isSameLocalDay } from "@/lib/date-utils";

interface Scope {
  view?: TaskView;
  listId?: string;
  smartListId?: string;
}

interface EditorHandle {
  flush: () => Promise<boolean>;
}

type CreateTaskMutationInput = CreateTaskInput & { openAfterCreate?: boolean };

const COMPLETED_TASK_REMOVAL_DELAY_MS = 200;

export function useTaskWorkspace() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const queryClient = useQueryClient();
  const editorRef = useRef<EditorHandle>(null);
  const quickAddRef = useRef<HTMLInputElement>(null);
  const windowWidth = useWindowWidth();
  const compactSidebar = windowWidth < 1280;
  const detailDrawer = windowWidth < 1120;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("todo-sidebar-collapsed") === "true",
  );
  const [sidebarOverlayOpen, setSidebarOverlayOpen] = useState(false);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [sort, setSortState] = useState<TaskSort>("manual");
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    action: () => void;
  } | null>(null);
  const [listDialog, setListDialog] = useState<{
    mode: "create" | "rename" | "color";
    list?: TaskList;
    groupId?: string;
  } | null>(null);
  const [groupDialog, setGroupDialog] = useState<{
    mode: "create" | "rename";
    group?: ListGroup;
  } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const completedRemovalTimersRef = useRef(new Set<number>());

  const scope: Scope = params.listId !== undefined
    ? { listId: params.listId }
    : params.smartListId !== undefined
      ? { smartListId: params.smartListId }
      : { view: (params.view as TaskView | undefined) || "inbox" };
  const selectedTaskId = new URLSearchParams(location.search).get("task") || undefined;
  const scopeKey = scope.listId
    ? `list:${scope.listId}`
    : scope.smartListId
      ? `smart-list:${scope.smartListId}`
      : `view:${scope.view}`;
  const isSettingsRoute = location.pathname === "/settings";
  const isProfileRoute = location.pathname === "/profile";
  const isAgentBoardRoute = location.pathname === "/agent-board";
  const isUtilityRoute = isSettingsRoute || isProfileRoute;

  useEffect(() => {
    setSortState(getTaskSort(scopeKey));
  }, [scopeKey]);

  useEffect(
    () => () => {
      completedRemovalTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      completedRemovalTimersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (isUtilityRoute || isAgentBoardRoute) return;
    setLastWorkspaceRoute(location.pathname, location.search);
    if (selectedTaskId) {
      setSelectedTaskId(scopeKey, selectedTaskId);
    }
  }, [
    location.pathname,
    location.search,
    scopeKey,
    selectedTaskId,
    isUtilityRoute,
    isAgentBoardRoute,
  ]);

  useEffect(() => {
    if (isUtilityRoute || isAgentBoardRoute || selectedTaskId) return;
    const savedTaskId = getSelectedTaskId(scopeKey);
    if (!savedTaskId) return;
    const searchParams = new URLSearchParams(location.search);
    searchParams.set("task", savedTaskId);
    navigate(`${location.pathname}?${searchParams}`, { replace: true });
  }, [
    scopeKey,
    isUtilityRoute,
    isAgentBoardRoute,
    selectedTaskId,
    location.pathname,
    location.search,
    navigate,
  ]);

  const setSort = useCallback(
    (value: TaskSort) => {
      setSortState(value);
      setTaskSort(scopeKey, value);
    },
    [scopeKey],
  );

  const health = useQuery({
    queryKey: queryKeys.health,
    queryFn: api.health,
    retry: false,
    // 看板页面不轮询；打开、回焦和手动刷新由看板自己触发。
    refetchInterval: isAgentBoardRoute ? false : 30_000,
  });
  const lists = useQuery({ queryKey: queryKeys.lists, queryFn: api.lists });
  const listGroups = useQuery({ queryKey: queryKeys.listGroups, queryFn: api.listGroups });
  const smartLists = useQuery({ queryKey: queryKeys.smartLists, queryFn: api.smartLists });
  const trashLists = useQuery({
    queryKey: queryKeys.trashLists,
    queryFn: api.trashLists,
    enabled: scope.view === "trash",
  });
  const archivedLists = useQuery({
    queryKey: queryKeys.archivedLists,
    queryFn: api.archivedLists,
    enabled: showArchived,
  });
  const tags = useQuery({ queryKey: queryKeys.tags, queryFn: api.tags });
  const currentList = lists.data?.find((item) => item.id === scope.listId);
  const currentSmartList = smartLists.data?.find((item) => item.id === scope.smartListId);
  const smartStatuses = currentSmartList?.filters.statuses || [];
  const smartIncludesActive = smartStatuses.includes("active");
  const smartIncludesCompleted = smartStatuses.includes("completed");
  const hasSeparateCompletedTasks = Boolean(
    scope.smartListId && smartIncludesActive && smartIncludesCompleted,
  );
  // 「未完成」= status !== 2（未开始/进行中/待审查）。智能清单的未完成区段不传 status，
  // 由服务端按清单的状态集合过滤，客户端再排除已完成（同时包含两类时避免漏掉 1/3）。
  const smartPrimaryStatus = scope.smartListId && !smartIncludesActive ? 2 : undefined;
  const listScopeId = useMemo(() => {
    if (scope.listId) return scope.listId;
    if (scope.view === "inbox") {
      return lists.data?.find((item) => item.system_type === "inbox")?.id;
    }
    return undefined;
  }, [scope.listId, scope.view, lists.data]);
  const tasks = useInfiniteQuery({
    queryKey: queryKeys.tasks(scopeKey, debouncedSearch, sort, smartPrimaryStatus),
    queryFn: ({ pageParam }) =>
      api.tasks({
        view: scope.view,
        dateSection: scope.view === "today" ? "today" : undefined,
        listId: scope.listId,
        smartListId: scope.smartListId,
        status: smartPrimaryStatus,
        query: debouncedSearch,
        sort,
        cursor: pageParam || undefined,
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor || undefined,
    enabled: health.isSuccess
      && !isAgentBoardRoute
      && (!scope.smartListId || currentSmartList !== undefined),
  });
  const overdueTasksQuery = useInfiniteQuery({
    queryKey: queryKeys.tasks(`${scopeKey}:overdue`, debouncedSearch, sort),
    queryFn: ({ pageParam }) => api.tasks({
      view: "today",
      dateSection: "overdue",
      query: debouncedSearch,
      sort,
      cursor: pageParam || undefined,
    }),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor || undefined,
    enabled: health.isSuccess && !isAgentBoardRoute && scope.view === "today",
  });
  const completedTasksQuery = useInfiniteQuery({
    queryKey: queryKeys.tasks(
      scopeKey,
      debouncedSearch,
      hasSeparateCompletedTasks ? sort : "created_desc",
      2,
    ),
    queryFn: ({ pageParam }) =>
      api.tasks({
        listId: listScopeId,
        smartListId: hasSeparateCompletedTasks ? scope.smartListId : undefined,
        status: 2,
        query: debouncedSearch,
        sort: hasSeparateCompletedTasks ? sort : "created_desc",
        cursor: pageParam || undefined,
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor || undefined,
    enabled: health.isSuccess
      && !isAgentBoardRoute
      && (!!listScopeId || hasSeparateCompletedTasks),
  });

  const taskItems = useMemo(
    () => (tasks.data?.pages.flatMap((page) => page.items) || []).filter((task) => {
      if (!scope.smartListId) return true;
      return smartIncludesActive ? task.status !== 2 : task.status === 2;
    }),
    [scope.smartListId, smartIncludesActive, tasks.data],
  );
  const completedTaskItems = useMemo(
    () => (completedTasksQuery.data?.pages.flatMap((page) => page.items) || [])
      .filter((task) => task.status === 2),
    [completedTasksQuery.data],
  );
  const overdueTaskItems = useMemo(
    () => overdueTasksQuery.data?.pages.flatMap((page) => page.items) || [],
    [overdueTasksQuery.data],
  );

  const refreshWorkspaceData = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    try {
      const refreshes: Promise<unknown>[] = [
        lists.refetch(),
        listGroups.refetch(),
        smartLists.refetch(),
        tags.refetch(),
        tasks.refetch(),
      ];
      if (scope.view === "today") refreshes.push(overdueTasksQuery.refetch());
      if (listScopeId) refreshes.push(completedTasksQuery.refetch());
      if (scope.view === "trash") refreshes.push(trashLists.refetch());
      if (showArchived) refreshes.push(archivedLists.refetch());
      if (selectedTaskId) {
        refreshes.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.task(selectedTaskId) }),
        );
      }
      await Promise.allSettled(refreshes);
    } finally {
      refreshingRef.current = false;
      setIsRefreshing(false);
    }
  }, [
    archivedLists,
    completedTasksQuery,
    listGroups,
    smartLists,
    listScopeId,
    lists,
    overdueTasksQuery,
    queryClient,
    scope.view,
    selectedTaskId,
    showArchived,
    tags,
    tasks,
    trashLists,
  ]);

  const toggleSidebar = () => {
    if (compactSidebar) {
      setSidebarOverlayOpen((value) => !value);
      return;
    }
    setSidebarCollapsed((value) => {
      localStorage.setItem("todo-sidebar-collapsed", String(!value));
      return !value;
    });
  };
  const effectiveSidebarCollapsed = compactSidebar ? !sidebarOverlayOpen : sidebarCollapsed;

  const navigateAfterFlush = useCallback(
    async (target: string) => {
      if (editorRef.current && !(await editorRef.current.flush())) return;
      setSidebarOverlayOpen(false);
      navigate(target);
    },
    [navigate],
  );

  const replaceTaskSelection = useCallback(
    (taskId: string | null) => {
      const searchParams = new URLSearchParams(location.search);
      if (taskId) searchParams.set("task", taskId);
      else searchParams.delete("task");
      const query = searchParams.toString();
      navigate(`${location.pathname}${query ? `?${query}` : ""}`, { replace: true });
    },
    [location.pathname, location.search, navigate],
  );

  const openTask = useCallback(
    async (taskId: string) => {
      if (selectedTaskId === taskId) return;
      if (editorRef.current && !(await editorRef.current.flush())) return;
      replaceTaskSelection(taskId);
    },
    [replaceTaskSelection, selectedTaskId],
  );

  const closeDetail = useCallback(async () => {
    if (editorRef.current && !(await editorRef.current.flush())) return;
    setSelectedTaskId(scopeKey, null);
    replaceTaskSelection(null);
  }, [replaceTaskSelection, scopeKey]);

  const createdTaskMatchesCurrentView = useCallback(
    (task: Task) => {
      const cleanedSearch = debouncedSearch.trim().toLowerCase();
      if (
        cleanedSearch &&
        !`${task.title} ${task.description}`.toLowerCase().includes(cleanedSearch)
      ) {
        return false;
      }

      if (scope.listId) {
        return task.deleted_at === null && task.status !== 2 && task.list_id === scope.listId;
      }
      if (scope.smartListId) return false;
      if (scope.view === "trash") return task.deleted_at !== null;
      if (scope.view === "completed") return task.deleted_at === null && task.status === 2;
      if (task.deleted_at !== null || task.status === 2) return false;
      if (scope.view === "inbox") return Boolean(listScopeId) && task.list_id === listScopeId;
      if (scope.view === "today") {
        return task.due_at !== null && isSameLocalDay(new Date(task.due_at), new Date());
      }
      return true;
    },
    [debouncedSearch, listScopeId, scope.listId, scope.smartListId, scope.view],
  );

  const createTask = useMutation({
    mutationFn: ({ openAfterCreate: _openAfterCreate, ...input }: CreateTaskMutationInput) => {
      const defaultListId = scope.smartListId ? undefined : scope.listId
        || lists.data?.find((item) => item.system_type === "inbox")?.id;
      return api.createTask({
        ...input,
        ...(!input.list_id && defaultListId ? { list_id: defaultListId } : {}),
      });
    },
    onSuccess: (task, input) => {
      queryClient.setQueryData(queryKeys.task(task.id), task);
      if (createdTaskMatchesCurrentView(task)) {
        insertTaskIntoListCache(
          queryClient,
          queryKeys.tasks(scopeKey, debouncedSearch, sort),
          task,
          sort,
        );
      }
      invalidateTaskData(queryClient, task.id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.smartLists });
    },
  });

  const renameTask = useCallback(
    async (task: Task, title: string) => {
      const saved = await api.updateTask(task.id, { title });
      updateTaskListCache(queryClient, task.id, { title: saved.title });
      queryClient.setQueryData(queryKeys.task(task.id), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.lists });
      void invalidateSmartListTasks(queryClient);
      return saved;
    },
    [queryClient],
  );

  const createInlineTask = useCallback(
    async (afterTask: Task, sortOrder: number) => {
      const task = await api.createTask({
        title: "",
        list_id: afterTask.list_id,
        sort_order: sortOrder,
      });
      if (!scope.smartListId) {
        insertTaskAfter(
          queryClient,
          queryKeys.tasks(scopeKey, debouncedSearch, sort),
          task,
          afterTask.id,
        );
      }
      queryClient.setQueryData(queryKeys.task(task.id), task);
      void queryClient.invalidateQueries({ queryKey: queryKeys.lists });
      await invalidateSmartListTasks(queryClient);
      return task;
    },
    [debouncedSearch, queryClient, scope.smartListId, scopeKey, sort],
  );

  const deleteInlineTask = useCallback(
    async (task: Task) => {
      await api.deleteTask(task.id);
      removeTaskFromCache(queryClient, task.id);
      queryClient.removeQueries({ queryKey: queryKeys.task(task.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.lists });
      void invalidateSmartListTasks(queryClient);
    },
    [queryClient],
  );

  const stateMutation = useMutation({
    mutationFn: ({ task, action }: { task: Task; action: "complete" | "reopen" }) =>
      action === "complete" ? api.completeTask(task.id) : api.reopenTask(task.id),
    onMutate: ({ task, action }) => {
      const optimisticTask: Task = {
        ...task,
        status: action === "complete" ? 2 : 0,
        completed_at: action === "complete" ? task.completed_at || new Date().toISOString() : null,
      };
      updateTaskListCache(queryClient, task.id, optimisticTask);
      queryClient.setQueryData(queryKeys.task(task.id), optimisticTask);
      return { previousTask: task };
    },
    onError: (_error, { task }, context) => {
      const previousTask = context?.previousTask || task;
      updateTaskListCache(queryClient, task.id, previousTask);
      queryClient.setQueryData(queryKeys.task(task.id), previousTask);
    },
    onSuccess: (task, { action }) => {
      const isRecurringCompletion = action === "complete" && Boolean(task.recurrence_type);
      if (!isRecurringCompletion) {
        updateTaskListCache(queryClient, task.id, task);
        queryClient.setQueryData(queryKeys.task(task.id), task);
      }
      if (action === "complete") {
        const timer = window.setTimeout(() => {
          completedRemovalTimersRef.current.delete(timer);
          invalidateTaskData(queryClient, task.id);
        }, COMPLETED_TASK_REMOVAL_DELAY_MS);
        completedRemovalTimersRef.current.add(timer);
        return;
      }
      invalidateTaskData(queryClient, task.id);
    },
  });

  const applyTaskShortcut = useCallback(
    async (task: Task, patch: TaskPatch) => {
      if (editorRef.current && !(await editorRef.current.flush())) return;
      const saved = await api.updateTask(task.id, patch);
      updateTaskListCache(queryClient, task.id, saved);
      queryClient.setQueryData(queryKeys.task(task.id), saved);
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    [queryClient],
  );

  const deleteTaskMutation = useMutation({
    mutationFn: api.deleteTask,
    onSuccess: (_, id) => {
      setSelectedTaskId(scopeKey, null);
      replaceTaskSelection(null);
      invalidateTaskData(queryClient, id);
    },
  });
  const restoreTaskMutation = useMutation({
    mutationFn: api.restoreTask,
    onSuccess: (task) => {
      setSelectedTaskId(scopeKey, null);
      replaceTaskSelection(null);
      invalidateTaskData(queryClient, task.id);
    },
  });
  const permanentTaskMutation = useMutation({
    mutationFn: api.permanentDeleteTask,
    onSuccess: (_, id) => {
      setSelectedTaskId(scopeKey, null);
      replaceTaskSelection(null);
      invalidateTaskData(queryClient, id);
    },
  });

  return {
    // State
    scope,
    selectedTaskId,
    scopeKey,
    search,
    setSearch,
    sort,
    setSort,
    confirm,
    setConfirm,
    listDialog,
    setListDialog,
    groupDialog,
    setGroupDialog,
    showArchived,
    setShowArchived,
    isRefreshing,
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarOverlayOpen,
    setSidebarOverlayOpen,
    compactSidebar,
    detailDrawer,
    effectiveSidebarCollapsed,
    
    // Queries
    health,
    lists,
    listGroups,
    smartLists,
    trashLists,
    archivedLists,
    tags,
    tasks,
    taskItems,
    overdueTasksQuery,
    overdueTaskItems,
    completedTasksQuery,
    completedTaskItems,
    hasSeparateCompletedTasks,
    listScopeId,
    currentList,
    currentSmartList,
    isSettingsRoute,
    isProfileRoute,
    isAgentBoardRoute,
    isUtilityRoute,
    
    // Refs
    editorRef,
    quickAddRef,
    
    // Actions
    toggleSidebar,
    navigateAfterFlush,
    openTask,
    closeDetail,
    refreshWorkspaceData,
    createTask,
    renameTask,
    createInlineTask,
    deleteInlineTask,
    stateMutation,
    applyTaskShortcut,
    deleteTaskMutation,
    restoreTaskMutation,
    permanentTaskMutation,
    
    // Navigation
    navigate,
    location,
  };
}

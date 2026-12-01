/**
 * The plugin's own Client context.
 *
 * Slot components receive props, not the context, so a page that needs another
 * Client service reads it through this one plugin-owned reference, captured in
 * `apply`. Reading through here keeps the lookups at their call sites instead of
 * threading services through every component.
 *
 * @module @local/task-board/client/plugin-context
 */

/** The slice of a Cordis Client context this plugin uses. */
export interface PluginContext {
  get: (name: string) => unknown
}

/** The captured context; undefined outside `apply`. */
let captured: PluginContext | undefined

/** Record the context of the running plugin instance. */
export function setPluginContext(context: PluginContext): void {
  captured = context
}

/**
 * Read one Client service by name.
 * @param name - service name, subpath included (e.g. `remote.session`).
 * @returns the service, or undefined when this profile has none.
 */
export function service<T>(name: string): T | undefined {
  return captured?.get(name) as T | undefined
}

/** The selected global panel, as the layout service and its store publish it. */
export interface PanelInfo {
  /** Selected global panel; null displays the current Conversation. */
  activePanelId: string | null
}

/** The layout service, read for panel navigation from the pinned board entry. */
export interface LayoutService {
  /** Select a registered global panel, or null to return to the Conversation. */
  selectPanel: (panelId: string | null) => void
}

/** The services the page reads, in the shapes it needs. */
export interface WorkspaceService {
  connectWorkspace: (workspaceId: string) => Promise<string>
  archiveSession: (sessionId: string, options?: { stopActivity?: boolean }) => Promise<unknown>
  startSession: (workspaceId: string, options: {
    prompt: string
    whenDraftExists: string
    agentPreset?: string
  }) => void
  /** Select one Session and show its conversation in the main view. */
  openSession: (sessionId: string) => void
}

/** The Workspace registry, read for the archive set that keeps rows unopenable. */
export interface WorkspacesService {
  list: {
    getSnapshot: () => { archivedSessionIds: readonly string[] }
  }
}

/** The Host session list as one navigation decision reads it. */
export interface SessionListSnapshot {
  /** Host list order; an archived session keeps its row here. */
  ids: readonly string[]
  byId: Record<string, { displayTitle?: string } | undefined>
  /** `pending` until the Host answers the first list read. */
  phase: 'pending' | 'ready'
}

/** The Session registry the page retains references from. */
export interface SessionsService {
  retain: (sessionId: string, options: { source: string }) => { release?: () => void }
  list: {
    getSnapshot: () => SessionListSnapshot
  }
}

/** The Host-side creator used when the client has not listed a workspace yet. */
export interface SessionCreator {
  create: (options: { workspaceId: string }) => Promise<{ sessionId?: string }>
}

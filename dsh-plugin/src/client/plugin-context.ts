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

/** The services the page reads, in the shapes it needs. */
export interface WorkspaceService {
  connectWorkspace: (workspaceId: string) => Promise<string>
  archiveSession: (sessionId: string, options?: { stopActivity?: boolean }) => Promise<unknown>
  startSession: (workspaceId: string, options: {
    prompt: string
    whenDraftExists: string
    agentPreset?: string
  }) => void
}

/** The Session registry the page retains references from. */
export interface SessionsService {
  retain: (sessionId: string, options: { source: string }) => { release?: () => void }
  list: {
    getSnapshot: () => { byId: Record<string, { displayTitle?: string } | undefined> }
  }
}

/** The Host-side creator used when the client has not listed a workspace yet. */
export interface SessionCreator {
  create: (options: { workspaceId: string }) => Promise<{ sessionId?: string }>
}

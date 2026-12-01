/**
 * Task board — the browser half of the `@local/task-board` bundle.
 *
 * Registers a global **Task board** main panel (reachable from the sidebar)
 * that renders the Host's task and issue snapshot and forwards every action to
 * the same JSON API the model tools use. The Host owns the CLIs, the AI 清单 API
 * client, and the caches, so this page needs no session binding and keeps
 * working while the assistant runs elsewhere.
 *
 * The bundle is a lazy factory: registering the slots is the only work it does
 * on load, and all copy goes through the Client locale service.
 *
 * @module @local/task-board/client
 */
import { BoardChatSurface } from './components/BoardChatSurface.tsx'
import { BoardIcon } from './components/BoardIcon.tsx'
import { BoardQuickAction } from './components/BoardQuickAction.tsx'
import { TaskBoardPage } from './components/TaskBoardPage.tsx'
import { NS, dictionaries } from './locales/index.ts'
import type { TranslateKey } from './locales/index.ts'
import { setPluginContext } from './plugin-context.ts'
import { PANEL_ID } from './types.ts'

/** Client services this half needs before it can register anything. */
export const inject = ['slots', 'locale', 'sessions', 'uiWorkspace', 'layout']

/** The slot service shape this module uses. */
interface SlotsService {
  inject(name: string, register: () => () => void): () => void
  register(specification: Record<string, unknown>, component: unknown): () => void
}

/** The locale service shape this module uses. */
interface LocaleService {
  register(namespace: string, dictionaries: Record<string, unknown>): () => void
  bind(namespace: string): (key: TranslateKey) => string
}

/** The Client context slice this module uses. */
interface ClientContext {
  get(name: string): unknown
  effect(callback: () => unknown, label?: string): () => void
  locale: LocaleService
  slots: SlotsService
}

/** Mount the Task board Client half. */
export function apply(ctx: ClientContext): void {
  setPluginContext(ctx)
  const locale = ctx.locale
  ctx.effect(() => locale.register(NS, dictionaries), 'task-board: dictionaries')
  const t = locale.bind(NS)

  // Declaring one session-scoped child hole is what makes the renderer hand
  // this entry `SessionProvider` and `renderFactorySlot`; without it the panel
  // can display nothing that belongs to a Session.
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    children: { 'task-board.chat': { kind: 'single', scope: 'session' } },
  }, TaskBoardPage)), 'task-board: main panel')

  ctx.effect(() => ctx.slots.inject('task-board.chat', () => ctx.slots.register({
    name: 'task-board.chat',
  }, BoardChatSurface)), 'task-board: board chat surface')

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 40,
    locale: NS,
    label: () => t('panel'),
  }, BoardIcon)), 'task-board: sidebar entry')

  // The panel list scrolls with the workspace region, so its board row can be
  // scrolled away once enough workspaces exist. This layer keeps a board
  // control in the sidebar's fixed New-session row: one click opens the board
  // and a second returns to the conversation.
  ctx.effect(() => ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
    name: 'sidebar.session.action',
    id: PANEL_ID,
    locale: NS,
  }, BoardQuickAction)), 'task-board: pinned sidebar action')
}

/**
 * The board's pinned entry in the sidebar's New-session row.
 *
 * The global panel list sits inside the sidebar's scrolling viewport, so its
 * board row scrolls out of sight as workspaces accumulate. This layer keeps one
 * compact control in the fixed part of the column, beside New session: it opens
 * the board, and pressing it while the board is open returns to the conversation
 * so a quick check does not leave the user without a way back.
 *
 * @module @local/task-board/client/components/BoardQuickAction
 */
import type { ReactNode } from 'react'
import quickCss from '../css/quick-action.css?inline'
import type { Translate } from '../locales/index.ts'
import { service } from '../plugin-context.ts'
import type { LayoutService, PanelInfo } from '../plugin-context.ts'
import { PANEL_ID } from '../types.ts'
import { BoardIcon } from './BoardIcon.tsx'

/** Props composed by the `sidebar.session.action` layer. */
export interface BoardQuickActionProps {
  /** Whether the sidebar renders wide content (false = 56px rail). */
  wide?: boolean
  /** The New-session row content this layer wraps. */
  children?: ReactNode
  /** The framework's panel-selection hook. */
  usePanelInfo?: (selector: (info: PanelInfo) => unknown) => unknown
  /** The board locale seat. */
  t?: Translate
}

/**
 * Wrap the New-session row with the pinned board control.
 * @param props - column width, the wrapped row content, panel state, and copy.
 * @returns the row content followed by the board entry.
 */
export function BoardQuickAction({ wide, children, usePanelInfo, t }: BoardQuickActionProps): ReactNode {
  // The slot always supplies the panel hook; the fallback keeps a test render
  // without the framework share from throwing.
  const selected = usePanelInfo !== undefined
    ? usePanelInfo(info => info.activePanelId) === PANEL_ID
    : false
  const label = t?.(selected ? 'boardQuickBack' : 'panel') ?? (selected ? '返回会话' : '任务看板')
  const edge = wide === false ? 18 : 16
  return (
    <>
      {children}
      <style>{quickCss}</style>
      <button
        type="button"
        className="tb-quick"
        data-wide={wide === false ? 'false' : 'true'}
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        title={label}
        onClick={() => {
          service<LayoutService>('layout')?.selectPanel(selected ? null : PANEL_ID)
        }}
      >
        <BoardIcon size={edge} />
      </button>
    </>
  )
}

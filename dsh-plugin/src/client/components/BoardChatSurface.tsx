/**
 * The board's in-panel conversation.
 *
 * It renders the shared Conversation content for the Session the page binds
 * through `SessionProvider`, so a follow-up question stays on the board instead
 * of taking over the main column. Only the Chat view is offered, matching the
 * compact surface.
 *
 * @module @local/task-board/client/components/BoardChatSurface
 */
import type { ReactNode } from 'react'

/** The single Chat view an embedded board conversation offers. */
function ChatOnlyView(props: { renderSlot: (name: string, params: Record<string, unknown>) => ReactNode }): ReactNode {
  return props.renderSlot('conversation.session', { view: 'chat' })
}

/** The board's in-panel conversation. */
export function BoardChatSurface(props: {
  renderFactorySlot?: (
    name: string,
    params: Record<string, unknown>,
    overrides: { slots: { views: unknown } },
  ) => ReactNode
}): ReactNode {
  const { renderFactorySlot } = props
  if (typeof renderFactorySlot !== 'function') {
    return <div className="tb-empty"><span>This panel cannot host a conversation.</span></div>
  }
  // A blank standalone Session is a hero; anything with history is active.
  return renderFactorySlot('conversation.content', {
    variant: 'embedded',
    phase: 'active',
    hero: false,
  }, {
    slots: { views: ChatOnlyView },
  })
}

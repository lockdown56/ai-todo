/**
 * The small popup menu shared by issue rows and task cards.
 *
 * The trigger is a real button; the panel closes on Escape, on a click outside,
 * and after any item runs. It holds no state of its own beyond open/closed, so a
 * caller can render one per row without coordinating them.
 *
 * @module @local/task-board/client/components/Menu
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

/** One selectable menu entry. */
export interface MenuItem {
  key: string
  label: string
  disabled?: boolean
  danger?: boolean
  onSelect: () => void
}

/** A trigger plus its popup panel. */
export function Menu({ label, items, ariaLabel, floating = false }: {
  label: ReactNode
  items: MenuItem[]
  ariaLabel: string
  floating?: boolean
}): ReactNode {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!floating || !open || !trigger || !panel) return

    // The top layer lets the panel escape the issue list's scroll clipping.
    const { top, right, bottom } = trigger.getBoundingClientRect()
    const gap = 4
    const viewport = document.documentElement
    const below = viewport.clientHeight - bottom - gap * 2
    const above = top - gap * 2
    panel.setAttribute('popover', 'manual')
    panel.showPopover()
    const placeAbove = panel.offsetHeight > below && above > below
    panel.style.maxHeight = `${Math.max(0, placeAbove ? above : below)}px`
    panel.style.left = `${Math.max(gap, right - panel.getBoundingClientRect().width)}px`
    panel.style.top = `${placeAbove ? top - gap - panel.offsetHeight : bottom + gap}px`

    const close = (): void => setOpen(false)
    const onScroll = (event: Event): void => {
      if (event.target !== panel) close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      if (panel.isConnected) panel.hidePopover()
      panel.removeAttribute('popover')
      panel.removeAttribute('style')
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [floating, open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <div className="tb-menu">
      <button
        ref={triggerRef}
        type="button"
        className="tb-btn tb-btn--ghost tb-menu-trigger"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation()
          setOpen(value => !value)
        }}
      >
        {label}
      </button>
      {open
        ? (
            <>
              <div
                className="tb-menu-backdrop"
                role="presentation"
                onClick={(event) => { event.stopPropagation(); setOpen(false) }}
              />
              <div
                ref={panelRef}
                className={`tb-menu-panel${floating ? ' tb-menu-panel--floating' : ''}`}
                role="menu"
                aria-label={ariaLabel}
              >
                {items.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    className={`tb-menu-item${item.danger === true ? ' is-danger' : ''}`}
                    disabled={item.disabled === true}
                    onClick={(event) => {
                      event.stopPropagation()
                      setOpen(false)
                      item.onSelect()
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </>
          )
        : null}
    </div>
  )
}

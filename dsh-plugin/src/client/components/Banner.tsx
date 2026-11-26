/**
 * The two trivial building blocks the page reuses.
 *
 * Both are plain markup with no state, kept in one module because every other
 * component imports them.
 *
 * @module @local/task-board/client/components/Banner
 */
import type { ReactNode } from 'react'

/** One banner with an optional action. */
export function Banner({ tone, children, action }: {
  tone?: 'error' | 'warn'
  children: ReactNode
  action?: ReactNode
}): ReactNode {
  return (
    <div className={`tb-banner${tone === undefined ? '' : ` is-${tone}`}`} role={tone === 'error' ? 'alert' : undefined}>
      <span>{children}</span>
      {action ?? null}
    </div>
  )
}

/** One labelled form control. */
export function Field({ label, children }: { label: ReactNode; children: ReactNode }): ReactNode {
  return (
    <label className="tb-field">
      <span>{label}</span>
      {children}
    </label>
  )
}

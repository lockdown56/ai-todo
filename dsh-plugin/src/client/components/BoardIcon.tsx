/**
 * The sidebar glyph: an issue joined to three states.
 *
 * @module @local/task-board/client/components/BoardIcon
 */
import type { ReactNode } from 'react'

/** Sidebar glyph: an issue joined to three states. */
export function BoardIcon({ size }: { size?: number }): ReactNode {
  const edge = typeof size === 'number' && size > 0 ? size : 20
  return (
    <svg
      width={edge}
      height={edge}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: 'block' }}
    >
      <path d="M5 4v16" />
      <circle cx={5} cy={5} r={1.4} fill="currentColor" stroke="none" />
      <path d="M5 9h3.5a2.5 2.5 0 0 1 2.5 2.5v2A2.5 2.5 0 0 0 13.5 16H16a2.5 2.5 0 0 1 2.5 2.5v1" />
      <rect x={12} y={2.5} width={8} height={4.5} rx={1.4} />
      <rect x={14.5} y={9.75} width={8} height={4.5} rx={1.4} />
      <rect x={12} y={17} width={8} height={4.5} rx={1.4} />
    </svg>
  )
}

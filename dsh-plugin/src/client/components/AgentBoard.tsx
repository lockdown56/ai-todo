import { format, type Translate } from '../locales/index.ts'
import type { AgentRunCard } from '../types.ts'
import { Checklist } from './Checklist.tsx'
import type { ChecklistBinding } from './Checklist.tsx'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

const statusLabels = {
  running: 'agentRunning',
  waiting_user: 'agentWaiting',
  completed: 'agentCompleted',
} as const

const agentStatuses = ['running', 'waiting_user', 'completed'] as const

export function AgentBoard({ t, runs, error, busyId, checklist, onComplete, onOpenSession, hasMore, onLoadMore }: {
  t: Translate
  runs: AgentRunCard[]
  error: string | null
  busyId: string
  /** The checklist writes bound to one run. */
  checklist: (runId: string) => ChecklistBinding
  onComplete: (id: string) => Promise<void>
  /** Navigate to the local session a card reports, when it has one. */
  onOpenSession: (run: AgentRunCard) => void
  hasMore: boolean
  onLoadMore: () => Promise<void>
}) {
  return (
    <div className="tb-board-wrap">
      {error !== null && <p className="tb-hint" role="status">{t('agentError')} · {error}</p>}
      <div className="tb-board tb-agent-board">
        {agentStatuses.map(status => {
          const columnRuns = runs.filter(run => run.status === status)
          const label = t(statusLabels[status])
          return (
            <section className="tb-col" key={status} aria-label={label} data-agent-status={status}>
              <h2 className="tb-col-title">
                <span>{label}</span>
                <span className="tb-col-count">{columnRuns.length}</span>
              </h2>
              <div className="tb-col-body">
                {columnRuns.length === 0 && <p className="tb-col-empty">{t('taskColumnEmpty')}</p>}
                {columnRuns.map(run => {
                  const timestamp = run.status === 'completed' ? run.changedAt : run.updatedAt
                  const updated = new Date(timestamp)
                  const hasUpdateTime = Number.isFinite(updated.getTime())
                  const openable = typeof run.sessionId === 'string' && run.sessionId !== ''
                  const externalUrl = typeof run.openUrl === 'string' && run.openUrl !== '' ? run.openUrl : null
                  const binding = checklist(run.id)
                  return (
                    <article className="tb-agent-card" key={run.id}>
                      <strong className="tb-task-title">{run.title}</strong>
                      <Checklist
                        t={t}
                        cardId={run.id}
                        items={run.items}
                        busy={binding.busy}
                        onToggle={binding.onToggle}
                        onAdd={binding.onAdd}
                        onRename={binding.onRename}
                        onDelete={binding.onDelete}
                      />
                      <div className="tb-task-meta">
                        {run.workspaceLabel && (
                          <span className="tb-chip" title={run.workspaceLabel}>{run.workspaceLabel}</span>
                        )}
                        <span className="tb-agent-source">{run.source || t('agentUnknownSource')}</span>
                      </div>
                      {(hasUpdateTime || openable || externalUrl !== null || run.status === 'waiting_user') && (
                        <div className="tb-agent-footer">
                          {hasUpdateTime && (
                            <time className="tb-hint" dateTime={timestamp}>
                              {format(t, t(run.status === 'completed' ? 'agentCompletedAt' : 'agentUpdatedAt'), { time: dateTime.format(updated) })}
                            </time>
                          )}
                          {(externalUrl !== null || openable || run.status === 'waiting_user') && (
                            <div className="tb-agent-actions">
                              {externalUrl !== null && (
                                <a className="tb-btn tb-agent-open" href={externalUrl}
                                  target="_blank" rel="noreferrer noopener"
                                  title={t('agentOpenSessionHint')}>
                                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7 9M6 3H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" /></svg>
                                  {t('agentOpenSession')}
                                </a>
                              )}
                              {openable && (
                                <button type="button" className="tb-btn tb-agent-open"
                                  title={t('agentOpenSessionHint')}
                                  onClick={() => onOpenSession(run)}>
                                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7 9M6 3H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" /></svg>
                                  {t('agentOpenSession')}
                                </button>
                              )}
                              {run.status === 'waiting_user' && (
                                <button type="button" className="tb-btn tb-agent-complete" disabled={busyId !== ''}
                                  onClick={() => { void onComplete(run.id) }}>
                                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" /></svg>
                                  {t(busyId === run.id ? 'agentCompleting' : 'agentComplete')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
                {status === 'completed' && hasMore && (
                  <button type="button" className="tb-btn" disabled={busyId !== ''}
                    onClick={() => { void onLoadMore() }}>
                    {t(busyId === 'agent-history' ? 'agentLoadingMore' : 'agentLoadMore')}
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

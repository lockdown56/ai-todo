import { format, type Translate } from '../locales/index.ts'
import type { AgentRunCard } from '../types.ts'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

const statusLabels = {
  running: 'agentRunning',
  waiting_user: 'agentWaiting',
  completed: 'agentCompleted',
} as const

const agentStatuses = ['running', 'waiting_user', 'completed'] as const

export function AgentBoard({ t, runs, error, busyId, onComplete, hasMore, onLoadMore }: {
  t: Translate
  runs: AgentRunCard[]
  error: string | null
  busyId: string
  onComplete: (id: string) => Promise<void>
  hasMore: boolean
  onLoadMore: () => Promise<void>
}) {
  return (
    <div className="tb-board-wrap">
      {error !== null && <p className="tb-hint" role="status">{t('agentError')} · {error}</p>}
      <div className="tb-board">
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
                  return (
                    <article className="tb-agent-card" key={run.id}>
                      <strong className="tb-task-title">{run.title}</strong>
                      <div className="tb-task-meta">
                        {run.workspaceLabel && (
                          <span className="tb-chip" title={run.workspaceLabel}>{run.workspaceLabel}</span>
                        )}
                        <span className="tb-chip">{run.source || t('agentUnknownSource')}</span>
                        <span className="tb-chip tb-agent-status" data-status={run.status}>{t(statusLabels[run.status])}</span>
                      </div>
                      {(hasUpdateTime || run.status === 'waiting_user') && (
                        <div className="tb-agent-footer">
                          {hasUpdateTime && (
                            <time className="tb-hint" dateTime={timestamp}>
                              {format(t, t(run.status === 'completed' ? 'agentCompletedAt' : 'agentUpdatedAt'), { time: dateTime.format(updated) })}
                            </time>
                          )}
                          {run.status === 'waiting_user' && (
                            <button type="button" className="tb-btn tb-btn--ghost" disabled={busyId !== ''}
                              onClick={() => { void onComplete(run.id) }}>
                              {t(busyId === run.id ? 'agentCompleting' : 'agentComplete')}
                            </button>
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

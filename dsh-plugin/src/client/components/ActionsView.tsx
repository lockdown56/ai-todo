/**
 * The Actions view: the SOPs the board can run.
 *
 * A **command** action is a flow of shell steps the Host executes; the view
 * shows each step's script before it runs, its live output, and the confirmation
 * gate when one stops. A **session** action is a prompt opened as a draft in a
 * workspace, so its button navigates instead of executing.
 *
 * The page owns the run state and the polling; this component only renders what
 * it is given.
 *
 * @module @local/task-board/client/components/ActionsView
 */
import type { ReactNode } from 'react'
import { format } from '../locales/index.ts'
import type { Translate, TranslateKey } from '../locales/index.ts'
import type { ActionRun, ActionRunStatus, ActionStepStatus, ActionSummary } from '../types.ts'

/** The label key of one run status. */
const RUN_STATUS_KEY: Record<ActionRunStatus, TranslateKey> = {
  running: 'actionStatusRunning',
  waiting: 'actionStatusWaiting',
  succeeded: 'actionStatusSucceeded',
  failed: 'actionStatusFailed',
  cancelled: 'actionStatusCancelled',
}

/** The label key of one step status. */
const STEP_STATUS_KEY: Record<ActionStepStatus, TranslateKey> = {
  pending: 'actionStepPending',
  running: 'actionStepRunning',
  waiting: 'actionStepWaiting',
  succeeded: 'actionStepSucceeded',
  failed: 'actionStepFailed',
  skipped: 'actionStepSkipped',
  cancelled: 'actionStepCancelled',
}

/** A local time for one epoch millisecond value. */
function timeText(at: number | null): string {
  if (at === null) return ''
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The status chip of one run. */
function RunBadge({ t, status }: { t: Translate; status: ActionRunStatus }): ReactNode {
  return <span className={`tb-chip tb-chip--${status}`}>{t(RUN_STATUS_KEY[status])}</span>
}

/** The status chip of one step. */
function StepBadge({ t, status }: { t: Translate; status: ActionStepStatus }): ReactNode {
  return <span className={`tb-chip tb-chip--${status}`}>{t(STEP_STATUS_KEY[status])}</span>
}

/** The props the page hands this view. */
export interface ActionsViewProps {
  t: Translate
  actions: ActionSummary[]
  selectedId: string | null
  onSelect: (actionId: string) => void
  /** The run the page is showing: the active one, or a history entry. */
  run: ActionRun | null
  /** Recent runs of the selected action, newest first. */
  runs: ActionRun[]
  /** Which action is busy and how, for disabling buttons. */
  busy: string
  error: string | null
  onCreate: () => void
  onRun: (actionId: string) => void
  onContinue: (runId: string) => void
  onCancel: (runId: string) => void
  onOpenSession: (action: ActionSummary) => void
  onSelectRun: (runId: string) => void
}

/** The Actions view. */
export function ActionsView(props: ActionsViewProps): ReactNode {
  const { t, actions, selectedId, run } = props
  const selected = actions.find(action => action.id === selectedId) ?? null
  const active = run !== null && (run.status === 'running' || run.status === 'waiting') ? run : null
  const busyRun = props.busy === 'run' || props.busy === 'continue' || props.busy === 'cancel'
  const selectable = props.runs.slice(0, 10)

  const list = (
    <div className="tb-list tb-action-list" role="list" aria-label={t('tabActions')}>
      <p className="tb-list-summary">
        {format(t, t('actionCount'), { count: actions.length })}
      </p>
      {actions.length === 0
        ? (
            <div className="tb-empty">
              <strong>{t('actionEmpty')}</strong>
              <p className="tb-hint">{t('actionEmptyBody')}</p>
            </div>
          )
        : actions.map((action) => {
            const status = action.activeRunId !== null ? 'running' : (action.lastRun?.status ?? null)
            return (
              <div key={action.id} role="listitem">
                <button
                  type="button"
                  className={`tb-row${action.id === selectedId ? ' is-selected' : ''}`}
                  onClick={() => props.onSelect(action.id)}
                >
                  <span className="tb-row-title">{action.name}</span>
                  <span className="tb-row-meta">
                    <span className={`tb-kind tb-kind--${action.kind}`}>
                      {action.kind === 'command' ? t('actionKindCommand') : t('actionKindSession')}
                    </span>
                    {status === null ? null : <RunBadge t={t} status={status} />}
                    <span className="tb-row-project">
                      {action.workspaceError !== null
                        ? t('actionWorkspaceMissing')
                        : action.workspaceTitle}
                    </span>
                  </span>
                </button>
              </div>
            )
          })}
    </div>
  )

  if (selected === null) {
    return (
      <div className="tb-body tb-body--actions">
        {list}
        <div className="tb-detail">
          <div className="tb-empty">
            <strong>{t('actionEmpty')}</strong>
            <p className="tb-hint">{t('actionEmptyBody')}</p>
            <button type="button" className="tb-btn tb-btn--primary" onClick={props.onCreate}>
              {t('actionNew')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const workspaceLine = selected.workspaceError !== null
    ? <span className="tb-warn-text">{selected.workspaceError}</span>
    : <span>{`${selected.workspaceTitle} · ${selected.workspacePath}`}</span>

  const detail = (
    <div className="tb-detail tb-action-detail">
      <div className="tb-section">
        <h2 className="tb-detail-title">{selected.name}</h2>
        <div className="tb-detail-meta">
          <span className={`tb-kind tb-kind--${selected.kind}`}>
            {selected.kind === 'command' ? t('actionKindCommand') : t('actionKindSession')}
          </span>
          {workspaceLine}
        </div>
        {selected.description === '' ? null : <p className="tb-prose">{selected.description}</p>}
        {props.error === null ? null : <p className="tb-warn-text">{props.error}</p>}
      </div>

      {selected.kind === 'session'
        ? (
            <div className="tb-section">
              <h3 className="tb-section-title">{t('actionPromptTitle')}</h3>
              <pre className="tb-textarea tb-textarea--mono tb-action-prompt">{selected.prompt}</pre>
              <div className="tb-actions">
                <button
                  type="button"
                  className="tb-btn tb-btn--primary"
                  disabled={selected.workspaceError !== null}
                  onClick={() => props.onOpenSession(selected)}
                >
                  {t('actionOpenSession')}
                </button>
              </div>
              <p className="tb-hint">{t('actionSessionHint')}</p>
            </div>
          )
        : (
            <div className="tb-section">
              <div className="tb-actions">
                <button
                  type="button"
                  className="tb-btn tb-btn--primary"
                  disabled={busyRun || active !== null || selected.workspaceError !== null}
                  onClick={() => props.onRun(selected.id)}
                >
                  {props.busy === 'run' ? t('actionRunning') : t('actionRun')}
                </button>
                {active === null
                  ? null
                  : (
                      <>
                        {active.status === 'waiting'
                          ? (
                              <button
                                type="button"
                                className="tb-btn"
                                disabled={props.busy === 'continue'}
                                onClick={() => props.onContinue(active.id)}
                              >
                                {t('actionConfirm')}
                              </button>
                            )
                          : null}
                        <button
                          type="button"
                          className="tb-btn tb-btn--danger"
                          disabled={props.busy === 'cancel'}
                          onClick={() => props.onCancel(active.id)}
                        >
                          {props.busy === 'cancel' ? t('actionCancelling') : t('actionCancel')}
                        </button>
                      </>
                    )}
              </div>
              <h3 className="tb-section-title">{t('actionSteps')}</h3>
              {selected.steps.map((step, index) => {
                const observed = run?.actionId === selected.id ? run.steps[index] : undefined
                return (
                  <div key={`${selected.id}-${index}`} className="tb-card tb-action-step">
                    <div className="tb-detail-meta">
                      <strong>{`${index + 1}. ${step.name}`}</strong>
                      <span className="tb-kind">
                        {step.kind === 'run' ? t('actionStepRun') : t('actionStepConfirm')}
                      </span>
                      {observed === undefined ? null : <StepBadge t={t} status={observed.status} />}
                    </div>
                    {observed?.error === undefined || observed.error === null
                      ? null
                      : <p className="tb-warn-text">{observed.error}</p>}
                    {observed === undefined || observed.log === ''
                      ? null
                      : (
                          <pre className="tb-run-log">
                            {observed.log}
                            {observed.logTruncated ? `\n${t('actionLogTruncated')}` : ''}
                          </pre>
                        )}
                  </div>
                )
              })}
              {selectable.length === 0
                ? <p className="tb-hint">{t('actionNeverRun')}</p>
                : (
                    <label className="tb-detail-meta">
                      <span>{t('actionHistory')}</span>
                      <select
                        className="tb-select"
                        value={run?.id ?? ''}
                        onChange={(event) => {
                          if (event.target.value !== '') props.onSelectRun(event.target.value)
                        }}
                      >
                        <option value="">{t('actionHistoryPick')}</option>
                        {selectable.map(entry => (
                          <option key={entry.id} value={entry.id}>
                            {`${timeText(entry.startedAt)} · ${t(RUN_STATUS_KEY[entry.status])}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
            </div>
          )}
    </div>
  )

  return (
    <div className="tb-body tb-body--actions">
      {list}
      {detail}
    </div>
  )
}

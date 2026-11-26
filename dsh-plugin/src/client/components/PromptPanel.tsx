/**
 * The prompt section: extra instructions, the generated text, and the actions.
 *
 * The panel owns no state. The page holds the prompt so a re-read of the same
 * issue after a save does not destroy work already done.
 *
 * @module @local/task-board/client/components/PromptPanel
 */
import type { ReactNode } from 'react'
import type { Translate } from '../locales/index.ts'
import type { PromptBusy, PromptState, WorkspacePicker } from '../types.ts'
import { PromptFields } from './PromptFields.tsx'

/** The prompt section. */
export function PromptPanel({ t, project, state, onGenerate, onExtraChange, onBranchChange, onStartSession, onCopy, busy, workspace }: {
  t: Translate
  project: string
  state: PromptState & { setPrompt: (value: string) => void }
  onGenerate: () => void
  onExtraChange: (value: string) => void
  onBranchChange: (value: string) => void
  onStartSession: () => void
  onCopy: (kind: 'prompt' | 'context') => void
  busy: PromptBusy
  workspace: WorkspacePicker
}): ReactNode {
  return (
    <div className="tb-card">
      <h3 className="tb-section-title">{t('promptTitle')}</h3>
      <PromptFields
        t={t}
        workspace={workspace}
        project={project}
        branch={state.branch}
        extra={state.extra}
        extraLabel={t('promptExtra')}
        onBranchChange={onBranchChange}
        onExtraChange={onExtraChange}
      />
      <div className="tb-actions">
        <button
          type="button"
          className="tb-btn"
          disabled={busy.generating}
          onClick={() => { void onGenerate() }}
        >
          {busy.generating ? t('generating') : t('generatePrompt')}
        </button>
      </div>
      {state.prompt === ''
        ? <p className="tb-hint">{t('promptEmpty')}</p>
        : (
            <textarea
              className="tb-textarea tb-textarea--mono"
              rows={14}
              value={state.prompt}
              onChange={event => state.setPrompt(event.target.value)}
            />
          )}
      {state.prompt === ''
        ? null
        : (
            <div className="tb-actions">
              <button type="button" className="tb-btn" onClick={() => { void onCopy('prompt') }}>
                {t('copyPrompt')}
              </button>
              <button type="button" className="tb-btn" onClick={() => { void onCopy('context') }}>
                {t('copyContext')}
              </button>
              <button
                type="button"
                className="tb-btn tb-btn--primary"
                disabled={busy.starting}
                onClick={() => { void onStartSession() }}
              >
                {busy.starting ? t('starting') : t('startSession')}
              </button>
            </div>
          )}
      <p className="tb-hint">{t('sessionHint')}</p>
    </div>
  )
}

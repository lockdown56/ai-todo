import type { ReactNode } from 'react'
import type { Translate } from '../locales/index.ts'
import type { WorkspacePicker } from '../types.ts'
import { BranchField } from './BranchField.tsx'
import { Field } from './Banner.tsx'

export function PromptFields({ t, workspace, project, branch, extra, extraLabel, onBranchChange, onExtraChange }: {
  t: Translate
  workspace: WorkspacePicker
  branch: string
  project: string
  extra: string
  extraLabel: string
  onBranchChange: (value: string) => void
  onExtraChange: (value: string) => void
}): ReactNode {
  return (
    <>
      <div className="tb-prompt-fields">
        <Field label={t('workspace')}>
          <select
            className="tb-select"
            value={workspace.value}
            onChange={event => workspace.onChange(event.target.value)}
          >
            <option value="">{t('workspaceAuto')}</option>
            {workspace.choices.map(choice => (
              <option key={choice.workspaceId} value={choice.workspaceId}>{choice.label}</option>
            ))}
          </select>
        </Field>
        <BranchField key={project} t={t} project={project} value={branch} onChange={onBranchChange} />
      </div>
      <Field label={extraLabel}>
        <textarea
          className="tb-textarea"
          rows={3}
          value={extra}
          placeholder={t('promptExtraPlaceholder')}
          onChange={event => onExtraChange(event.target.value)}
        />
      </Field>
    </>
  )
}

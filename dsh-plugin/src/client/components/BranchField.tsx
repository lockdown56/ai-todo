import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { callApi } from '../api.ts'
import type { Translate } from '../locales/index.ts'
import { Field } from './Banner.tsx'

interface Branches {
  names: string[]
  truncated: boolean
}

export function BranchField({ t, project, value, onChange }: {
  t: Translate
  project: string
  value: string
  onChange: (branch: string) => void
}): ReactNode {
  const [manual, setManual] = useState(false)
  const [branches, setBranches] = useState<Branches | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (project === '') return
    const controller = new AbortController()
    void callApi<Branches>('branches', { project }, controller.signal).then(
      result => { if (!controller.signal.aborted) setBranches(result) },
      () => { if (!controller.signal.aborted) setFailed(true) },
    )
    return () => controller.abort()
  }, [project])

  const names = branches?.names ?? []
  return (
    <div className="tb-section">
      <Field label={t('branch')}>
        <select
          className="tb-select"
          value={manual ? 'manual' : value === '' ? '' : `branch:${value}`}
          onChange={event => {
            const selected = event.target.value
            setManual(selected === 'manual')
            if (selected !== 'manual') onChange(selected.slice('branch:'.length))
          }}
        >
          <option value="">{t('branchAuto')}</option>
          {value !== '' && !manual && !names.includes(value)
            ? <option value={`branch:${value}`}>{value}</option>
            : null}
          {names.map(name => <option key={name} value={`branch:${name}`}>{name}</option>)}
          <option value="manual">{t('branchManual')}</option>
        </select>
      </Field>
      {manual ? (
        <Field label={t('branchManualLabel')}>
          <input
            className="tb-input"
            type="text"
            value={value}
            placeholder={t('branchPlaceholder')}
            onChange={event => onChange(event.target.value)}
          />
        </Field>
      ) : null}
      {project !== '' && branches === null && !failed ? <p className="tb-hint" role="status">{t('branchesLoading')}</p> : null}
      {failed ? <p className="tb-hint" role="status">{t('branchesFailed')}</p> : null}
      {branches?.truncated ? <p className="tb-hint">{t('branchesTruncated')}</p> : null}
    </div>
  )
}

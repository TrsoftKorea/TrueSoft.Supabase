import { useCallback, useEffect, useMemo, useState } from 'react'
import { Save } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { CardHeader, FormCard } from '../../components/ui/Card'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { LastEdited } from '../../components/ui/LastEdited'
import { Button } from '../../components/ui/Button'
import { inputCls } from '../../components/ui/Input'
import { Switch } from '../../components/ui/Switch'

/** 제한값 한 칸. min·max 는 서버(admin-api·RPC)가 막는 범위와 같게 둔다. */
export type LimitField = {
  /** 저장할 때 서버로 보낼 파라미터 이름 */
  param: string
  /** 조회 응답에서 현재 값을 읽을 키 */
  field: string
  label: string
  hint: string
  min: number
  max: number
  /** 0 을 "끔"으로 받는다 — 범위(min~max) 밖이어도 0 은 통과. */
  zeroOff?: boolean
}

/** 제한 전체를 켜고 끄는 스위치(요청 제한처럼 기본으로 꺼 두는 제한). 저장할 때 다른 칸과 함께 보낸다. */
export type LimitToggle = {
  param: string
  field: string
  label: string
  hint: string
}

/** 제한값 조회 응답. 값 칸은 제한마다 다르고 아래 둘은 공통이다. */
export type LimitsResponse = Record<string, number | string | boolean | null> & {
  updated_at?: string | null
  updated_by?: string | null
}

/**
 * 제한값 폼. 설정 화면의 우편·친구·로비 카드가 모양이 같아 하나로 쓴다 — 복제해 두면 한쪽만 고쳐져 갈라진다.
 *
 * 범위 검사는 화면·엣지 함수·DB 세 곳에 같은 값으로 둔다. 화면만 막으면 검증이 없는 것과
 * 같고, DB 만 막으면 운영자가 저장을 누른 뒤에야 영문 제약조건 오류를 본다.
 */
export function LimitsForm({
  target,
  report,
  title,
  description,
  getAction,
  updateAction,
  fields,
  toggle,
  confirmTitle = '제한값을 바꿀까요?',
  onSaved,
  blocked,
}: {
  target: ProjectTarget
  report: (e: unknown, fallback: string) => void
  title: string
  description: string
  getAction: string
  updateAction: string
  fields: LimitField[]
  /** 하나 또는 여럿. 위에서부터 차례로 보인다. */
  toggle?: LimitToggle | LimitToggle[]
  confirmTitle?: string
  /** 저장이 끝난 뒤 — 같은 화면의 다른 카드가 바뀐 값을 다시 읽어야 할 때(요청 제한을 끄면 제한 목록이 빈다). */
  onSaved?: () => void
  /** 칸·스위치 이름(param) → 까닭. 그 칸은 잠기고 안내 자리에 까닭이 보인다 — 값은 그대로 저장된다. */
  blocked?: Record<string, string> | undefined
}) {
  const toggles = useMemo(() => (toggle ? (Array.isArray(toggle) ? toggle : [toggle]) : []), [toggle])
  const [current, setCurrent] = useState<LimitsResponse | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [enabled, setEnabled] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [saveError, setSaveError] = useState('')

  const apply = useCallback((s: LimitsResponse) => {
    setCurrent(s)
    const next: Record<string, string> = {}
    for (const f of fields) next[f.param] = String(s[f.field] ?? '')
    setValues(next)
    setEnabled(Object.fromEntries(toggles.map((t) => [t.param, s[t.field] === true])))
  }, [fields, toggles])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      apply(await callAdmin<LimitsResponse>(target, getAction))
    } catch (e: unknown) {
      setCurrent(null)
      report(e, '설정을 불러오지 못했습니다.')
    } finally {
      setLoading(false)
    }
  }, [target, getAction, report, apply])

  useEffect(() => { void load() }, [load])

  // 빈 칸은 Number('') === 0 이라 그냥 두면 0 이 저장된다. 간격은 0 이 "제한 없음"이라
  // DB CHECK 도 안 걸려, 칸을 지운 실수가 도배 방지를 끄는 것으로 이어진다.
  const parsed: Record<string, number | null> = {}
  for (const f of fields) parsed[f.param] = parseField(values[f.param] ?? '', f)

  const invalid = fields.some((f) => parsed[f.param] === null)
  const toggleChanged = (t: LimitToggle) => !!current && (enabled[t.param] ?? false) !== (current[t.field] === true)
  const changed = !!current && (toggles.some(toggleChanged) || fields.some((f) => parsed[f.param] !== current[f.field]))

  const edit = (param: string) => (v: string) => {
    setValues((prev) => ({ ...prev, [param]: v }))
    setSaved(false)
  }

  const save = async () => {
    if (invalid) return
    setSaving(true)
    setSaved(false)
    setSaveError('')
    try {
      apply(await callAdmin<LimitsResponse>(target, updateAction, { ...parsed, ...enabled }))
      setSaved(true)
      setConfirming(false)
      onSaved?.()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) report(e, '')
      else setSaveError(e instanceof Error ? e.message : '설정을 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormCard>
      <CardHeader title={title} description={description} />

      {toggles.map((t) => (
        <div key={t.param} className="space-y-1">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-neutral-800">{t.label}</span>
            <Switch label={t.label} value={enabled[t.param] ?? false} disabled={loading || !current || !!blocked?.[t.param]}
              onChange={(v) => { setEnabled((prev) => ({ ...prev, [t.param]: v })); setSaved(false) }} />
          </div>
          <p className="text-xs text-neutral-500">{blocked?.[t.param] ?? t.hint}</p>
        </div>
      ))}

      {fields.map((f) => (
        <Field
          key={f.param}
          label={f.label}
          hint={blocked?.[f.param] ?? f.hint}
          value={values[f.param] ?? ''}
          onChange={edit(f.param)}
          disabled={loading || !current || !!blocked?.[f.param]}
          limits={f}
        />
      ))}

      <div className="flex items-center gap-3 pt-1">
        <Button variant="primary"
          onClick={() => { setSaveError(''); setConfirming(true) }}
          disabled={saving || loading || !current || invalid || !changed}
        >
          <Save className="w-3.5 h-3.5" />
          저장
        </Button>
        {saved && <span className="text-sm text-green-600 whitespace-nowrap">저장했습니다.</span>}
        {typeof current?.updated_at === 'string' && (
          <LastEdited at={current.updated_at} by={typeof current.updated_by === 'string' ? current.updated_by : null} />
        )}
      </div>

      <ConfirmDialog
        open={confirming}
        title={confirmTitle}
        description="모든 플레이어에게 곧바로 적용됩니다."
        confirmLabel="저장"
        busy={saving}
        error={saveError}
        onConfirm={() => void save()}
        onCancel={() => setConfirming(false)}
      >
        {current && (
          <ul className="space-y-1 text-sm text-neutral-700">
            {toggles.map((t) => (
              <li key={t.param} className="flex items-center gap-2 whitespace-nowrap">
                <span className="text-neutral-500">{t.label}</span>
                <span className={toggleChanged(t) ? 'text-neutral-400 line-through' : 'text-neutral-400'}>{current[t.field] === true ? '켬' : '끔'}</span>
                {toggleChanged(t) && <span className="text-neutral-900 font-medium">→ {enabled[t.param] ? '켬' : '끔'}</span>}
              </li>
            ))}
            {fields.map((f) => (
              <ChangeRow key={f.param} label={f.label} before={Number(current[f.field])} after={parsed[f.param] ?? null} />
            ))}
          </ul>
        )}
      </ConfirmDialog>
    </FormCard>
  )
}

/** 빈 칸·범위 밖이면 null. 저장 버튼은 null 이 하나라도 있으면 눌리지 않는다. */
function parseField(raw: string, limits: { min: number; max: number; zeroOff?: boolean | undefined }): number | null {
  if (raw.trim() === '') return null
  const n = Number(raw)
  if (limits.zeroOff && n === 0) return 0
  if (!Number.isInteger(n) || n < limits.min || n > limits.max) return null
  return n
}

function ChangeRow({ label, before, after }: { label: string; before: number; after: number | null }) {
  const same = before === after
  return (
    <li className="flex items-center gap-2 whitespace-nowrap">
      <span className="text-neutral-500">{label}</span>
      <span className={same ? 'text-neutral-400' : 'text-neutral-400 line-through'}>{before}</span>
      {!same && <span className="text-neutral-900 font-medium">→ {after}</span>}
    </li>
  )
}

function Field({
  label,
  hint,
  value,
  onChange,
  disabled,
  limits,
}: {
  label: string
  hint: string
  value: string
  onChange: (v: string) => void
  disabled: boolean
  limits: { min: number; max: number; zeroOff?: boolean | undefined }
}) {
  const bad = !disabled && parseField(value, limits) === null
  return (
    <div className="space-y-1">
      <label className="block text-sm font-medium text-neutral-800">{label}</label>
      <input
        type="number"
        min={limits.min}
        max={limits.max}
        className={`${inputCls} w-40 ${bad ? 'border-red-400 focus:border-red-400 focus:ring-red-200' : ''}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className={`text-xs ${bad ? 'text-red-600' : 'text-neutral-500'}`}>
        {bad ? `${limits.zeroOff ? '0 또는 ' : ''}${limits.min}에서 ${limits.max} 사이의 정수를 넣어 주세요.` : hint}
      </p>
    </div>
  )
}

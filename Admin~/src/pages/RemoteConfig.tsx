import { Select } from '../components/ui/Select'
import { useEffect, useMemo, useState, useCallback } from 'react'
import { GripVertical, Plus, Pencil, Trash2 } from 'lucide-react'
import { FIELD_DESCRIPTION_MAX, FIELD_META_MAX, descriptionAt, fieldPaths, fieldRows, metaFrom, moveField, type FieldMeta, type FieldRow } from './remoteConfig/FieldMeta'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { usePendingChanges } from '../lib/pendingChanges'
import { descriptionProblem } from '../lib/fieldDescription'
import { PageHeader } from '../components/ui/PageHeader'
import { dangerInputCls, inputCls, inputCompactCls } from '../components/ui/Input'
import { CardHeader, WhiteCard } from '../components/ui/Card'
import { DataTable, TableCard, type Column } from '../components/ui/DataTable'
import { StatusText, Tag } from '../components/ui/StatusText'
import { PendingChanges, type PendingItem } from '../components/ui/PendingChanges'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { EditDialog } from '../components/ui/EditDialog'
import { TypedValueInput, parseTypedValue, detectValueType, type ValueType } from '../components/ui/TypedValueField'
import { opLabel } from '../lib/schemaLabels'
import { Button } from '../components/ui/Button'
import { RefreshButton } from '../components/ui/FilterBar'
import { LastEdited } from '../components/ui/LastEdited'

type ConfigRow = {
  key: string
  value_json: Record<string, unknown>
  enabled: boolean
  requires_auth: boolean
  description: string | null
  version: number
  /** 콘솔 표의 차례 — 서버가 등록할 때 맨 뒤 순번을 붙인다. 아직 없는 줄은 맨 뒤. */
  sort_order?: number | null
  /** 값 안 필드의 설명·차례. 게시 없이 바로 저장한다. */
  field_meta?: FieldMeta[] | null
}

const DESCRIPTION_MAX = 200
const byOrder = (a: ConfigRow, b: ConfigRow) =>
  (a.sort_order ?? Number.MAX_SAFE_INTEGER) - (b.sort_order ?? Number.MAX_SAFE_INTEGER)
type OperatorValue = { value_json: Record<string, unknown>; updated_at: string; updated_by: string | null }
type Effective = { value_json: Record<string, unknown>; enabled: boolean; requires_auth: boolean; deleted: boolean; pendingId: number | null }

const formatItemValue = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

function NewConfigModal({ target, onUnauthenticated, existingKeys, keysReady, onClose, onCreated }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  /** 라이브 키 + 게시 대기 중인 키. */
  existingKeys: string[]
  /** 라이브 목록과 대기 목록을 둘 다 불러왔는지. 못 불러왔으면 겹치는지 알 수 없다. */
  keysReady: boolean
  onClose: () => void
  onCreated: () => void
}) {
  const [key, setKey] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [requiresAuth, setRequiresAuth] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const submit = async () => {
    if (!key.trim() || loading) return
    // 이미 있는 키로 "추가"를 게시하면 그 키의 필드가 전부 비워진다.
    if (!keysReady) {
      setError('설정 목록을 불러오지 못해 키가 겹치는지 확인할 수 없습니다. 새로고침한 뒤 다시 시도해 주세요.')
      return
    }
    if (existingKeys.includes(key.trim())) {
      setError('이미 있는 키입니다. 목록에서 그 설정을 골라 필드를 추가하세요.')
      return
    }
    setLoading(true); setError('')
    try {
      await callAdmin(target, 'remoteConfig.stageNew', { key: key.trim(), enabled, requiresAuth })
      onCreated()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '실패했습니다.')
    } finally { setLoading(false) }
  }

  return (
    <EditDialog
      error={error || undefined}
      title="설정 추가"
      busy={loading}
      onClose={onClose}
      footer={<>
        <Button variant="outline" onClick={onClose} disabled={loading}>취소</Button>
        <Button variant="primary" onClick={() => { void submit() }} disabled={loading || !key.trim()}>
          {loading ? '추가 중…' : '추가'}
        </Button>
      </>}
    >
          <div>
            <label className="block text-xs text-neutral-500 mb-1">키</label>
            <input value={key} onChange={(e) => setKey(e.target.value)} className={inputCls + ' w-full'} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="rounded" />
            활성
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={requiresAuth} onChange={(e) => setRequiresAuth(e.target.checked)} className="rounded" />
            인증 필요
          </label>
    </EditDialog>
  )
}

/**
 * 필드 설명 — 값과 같은 창에서 고친다. 값은 게시 흐름을 타고 설명은 바로 저장된다.
 * subFields 는 그 필드 아래 하위 필드(묶음일 때), initial 은 지금 설명, save 는 바꾼 설명(path → 글)을 저장하고 실패 사유를 돌려준다.
 */
type DescriptionEdit = {
  subFields: { path: string; name: string; depth: number }[]
  initial: Record<string, string>
  save: (next: Record<string, string>) => Promise<string | null>
}

function ItemModal({ target, onUnauthenticated, configKey, itemKey, currentValue, existingKeys, onClose, onSaved, save, titles, descriptions }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  configKey: string
  itemKey: string | null
  currentValue: unknown
  existingKeys: string[]
  onClose: () => void
  onSaved: () => void
  /** 주면 게시 대기 대신 이것으로 저장한다(테스트 플레이어 값). */
  save?: (itemKey: string, value: unknown) => Promise<void>
  titles?: { add: string; edit: string }
  /** 주면 설명 칸이 보인다. 게시 전인 키처럼 설명을 적을 곳이 없으면 주지 않는다. */
  descriptions?: DescriptionEdit
}) {
  // 추가 창에서 값을 담은 뒤에는 그 필드의 수정 창이 된다 — 설명만 실패해 다시 누를 때 방금 담은 이름에 「이미 있는 필드명」으로 막히지 않게.
  const [editingKey, setEditingKey] = useState(itemKey)
  const isNew = editingKey === null
  const [key, setKey] = useState(itemKey ?? '')
  const [type, setType] = useState<ValueType>(() => (itemKey === null ? 'string' : detectValueType(currentValue)))
  const [text, setText] = useState(() => {
    if (itemKey === null) return ''
    if (type === 'json') return JSON.stringify(currentValue, null, 2)
    return String(currentValue)
  })
  const [boolValue, setBoolValue] = useState(() => (typeof currentValue === 'boolean' ? currentValue : true))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  // 설명 — 이 필드 자신과 하위 필드. 추가 창에서는 넣은 필드명이 그 자리의 path 가 된다.
  const [ownDesc, setOwnDesc] = useState(() => (itemKey ? descriptions?.initial[itemKey] ?? '' : ''))
  const [subDesc, setSubDesc] = useState<Record<string, string>>(() =>
    Object.fromEntries((descriptions?.subFields ?? []).map((f) => [f.path, descriptions?.initial[f.path] ?? ''])))
  // 마지막으로 담은 필드명·값 — 설명 저장만 실패해 다시 누를 때 같은 값은 또 담지 않고, 값을 고쳤으면 새 값을 담는다.
  const [staged, setStaged] = useState<{ key: string; json: string } | null>(null)
  // 고친 설명만 검사한다 — 규칙이 생기기 전에 적힌 옛 설명이 값 저장까지 막지 않게.
  const problemOf = (path: string, s: string) =>
    s.trim() === (descriptions?.initial[path] ?? '').trim() ? null : descriptionProblem(s, FIELD_DESCRIPTION_MAX)
  const ownProblem = problemOf(key.trim(), ownDesc)
  const descProblem = ownProblem ?? Object.entries(subDesc).map(([p, s]) => problemOf(p, s)).find((m) => m !== null) ?? null

  const submit = async () => {
    if (!key.trim() || loading || descProblem) return
    setError('')
    // 같은 이름으로 추가하면 서버는 그 필드의 값을 바꿔 버린다 — 추가 창에서는 막고 수정으로 보낸다.
    if (isNew && (existingKeys.includes(key.trim()) || key.trim() === '__meta')) {
      setError('이미 있는 필드명입니다. 목록에서 그 필드의 수정을 누르세요.')
      return
    }
    const parsed = parseTypedValue(type, text, boolValue)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    const valueJson = JSON.stringify(parsed.value)
    const valueChanged = staged
      ? staged.key !== key.trim() || staged.json !== valueJson
      : isNew || valueJson !== JSON.stringify(currentValue)
    const nextDesc: Record<string, string> = descriptions ? { ...subDesc, [key.trim()]: ownDesc } : {}
    // 새 필드 이름에 남은 옛 설명(같은 이름을 담았다 버린 필드 등)이 있으면 함께 정리한다 — 저장 때 값에 없는 경로는 버려지고,
    // 안 그러면 그 이름의 하위 필드 설명이 되살아난다.
    const k = key.trim()
    const stale = itemKey === null && !!descriptions && Object.keys(descriptions.initial).some((p) => p === k || p.startsWith(k + '.'))
    const descChanged = !!descriptions && (stale || Object.entries(nextDesc).some(([p, d]) => d.trim() !== (descriptions.initial[p] ?? '').trim()))
    if (!valueChanged && !descChanged) { onSaved(); return }
    setLoading(true)
    try {
      if (valueChanged) {
        if (save) await save(key.trim(), parsed.value)
        else await callAdmin(target, 'remoteConfig.stageItem', { key: configKey, itemKey: key.trim(), itemValue: parsed.value })
        setStaged({ key: key.trim(), json: valueJson })
        if (isNew) setEditingKey(key.trim())
      }
      if (descChanged) {
        const failed = await descriptions!.save(nextDesc)
        if (failed) {
          setError(valueChanged || staged ? `값은 변경 관리에 담았지만 설명은 저장하지 못했습니다. ${failed}` : failed)
          return
        }
      }
      onSaved()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '저장에 실패했습니다.')
    } finally { setLoading(false) }
  }

  // 값을 담은 적이 있으면 닫을 때도 저장처럼 마친다 — 화면이 변경 관리를 다시 읽어 담긴 값이 표·미게시 목록에 보인다.
  const close = staged ? onSaved : onClose

  return (
    <EditDialog
      error={error || undefined}
      title={isNew ? (titles?.add ?? '필드 추가') : (titles?.edit ?? '필드 수정')}
      description={isNew ? undefined : editingKey ?? undefined}
      busy={loading}
      onClose={close}
      footer={<>
        <Button variant="outline" onClick={close} disabled={loading}>취소</Button>
        <Button variant="primary" onClick={() => { void submit() }} disabled={loading || !key.trim() || !!descProblem}>
          {loading ? '저장 중…' : '저장'}
        </Button>
      </>}
    >
          {isNew && (
            <div>
              <label className="block text-xs text-neutral-500 mb-1">필드명</label>
              <input value={key} onChange={(e) => setKey(e.target.value)} className={inputCls + ' w-full'} />
            </div>
          )}
          <div>
            <label className="block text-xs text-neutral-500 mb-1">타입</label>
            <Select
              value={type}
              onChange={(v) => {
                const next = v as ValueType
                setType(next)
                // 새 타입으로도 읽히는 값이면 남긴다 — 타입만 고치려다 값을 다시 치게 하지 않는다.
                if (next === 'boolean') {
                  if (text.trim() === 'true' || text.trim() === 'false') setBoolValue(text.trim() === 'true')
                } else if (!parseTypedValue(next, text, boolValue).ok) {
                  setText('')
                }
              }}
              className="w-full"
            >
              <option value="string">문자열</option>
              <option value="number">숫자</option>
              <option value="boolean">참/거짓</option>
              <option value="json">JSON</option>
            </Select>
          </div>
          <TypedValueInput type={type} text={text} onTextChange={setText} boolValue={boolValue} onBoolChange={setBoolValue} />
          {descriptions && (
            <div>
              <label className="block text-xs text-neutral-500 mb-1">설명</label>
              <input value={ownDesc} onChange={(e) => setOwnDesc(e.target.value)} className={`${ownProblem ? dangerInputCls : inputCls} w-full`} />
            </div>
          )}
          {descriptions && descriptions.subFields.length > 0 && (
            <div>
              <div className="text-xs text-neutral-500 mb-1">하위 필드 설명</div>
              <div className="space-y-2">
                {descriptions.subFields.map((f) => (
                  <div key={f.path} className="flex items-center gap-2">
                    <span className="w-28 sm:w-40 shrink-0 truncate font-mono text-sm text-neutral-700" style={{ paddingLeft: (f.depth - 1) * 16 }} title={f.path}>{f.name}</span>
                    <input value={subDesc[f.path] ?? ''} onChange={(e) => setSubDesc({ ...subDesc, [f.path]: e.target.value })}
                      className={`${problemOf(f.path, subDesc[f.path] ?? '') ? dangerInputCls : inputCompactCls} flex-1 min-w-0`} />
                  </div>
                ))}
              </div>
            </div>
          )}
          {descriptions && (
            <p className={`text-xs ${descProblem ? 'text-red-600' : 'text-neutral-500'}`}>
              {descProblem ?? '설명은 게시 없이 바로 바뀝니다.'}
            </p>
          )}
    </EditDialog>
  )
}

export default function RemoteConfig({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const [rows, setRows] = useState<ConfigRow[]>([])
  const { drafts: allDrafts, error: draftsError, reload: reloadDrafts } = usePendingChanges()
  const drafts = useMemo(() => (allDrafts ?? []).filter((d) => d.feature === 'remote_config'), [allDrafts])
  const [loading, setLoading] = useState(true)
  const [selectedKey, setSelectedKey] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [deleteKey, setDeleteKey] = useState('')
  const [itemModal, setItemModal] = useState<{ itemKey: string | null; value: unknown } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [deleteItemTarget, setDeleteItemTarget] = useState<{ itemKey: string; value: unknown } | null>(null)
  // 테스트 플레이어 값 — 게시 단계 없이 저장하는 즉시 테스트 플레이어(원격 설정 미리 받기 권한)에게 간다. 못 불러왔으면 null.
  const [opValues, setOpValues] = useState<Record<string, OperatorValue> | null>(null)
  const [opModal, setOpModal] = useState<{ itemKey: string | null; value: unknown } | null>(null)
  const [opDelete, setOpDelete] = useState<{ itemKey: string; value: unknown } | null>(null)

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  // 대기 중 변경 조회 실패(인증 실패 제외)는 공유 컨텍스트가 조용히 삼키므로, 여기로 넘어오면
  // 기존 에러 배너에 실어 보여준다.
  useEffect(() => {
    if (draftsError) setError(draftsError)
  }, [draftsError])

  // 라이브 값(rows)은 게시(publish) 전까지 안 바뀐다 — 이 화면의 모든 조작은 대기(draft)만
  // 건드리므로, 필드 하나 고칠 때마다 라이브 표까지 통째로 다시 받을 필요가 없다.
  const reloadRows = useCallback(async () => {
    try {
      const cfg = await callAdmin<{ rows: ConfigRow[] }>(target, 'remoteConfig.list')
      setRows(cfg.rows)
      setLoadFailed(false)
    } catch (e: unknown) {
      report(e, '원격 설정을 불러오지 못했습니다.')
      setLoadFailed(true)
    }
  }, [target, report])

  const reloadOpValues = useCallback(async () => {
    try {
      setOpValues(await callAdmin<Record<string, OperatorValue>>(target, 'remoteConfig.getOperatorValues'))
    } catch (e: unknown) {
      setOpValues(null)
      report(e, '테스트 플레이어 값을 불러오지 못했습니다.')
    }
  }, [target, report])

  // 항목 하나를 고쳐도 서버에는 그 키의 테스트 플레이어 값 전체를 보낸다(빈 객체면 지운다).
  const saveOpValue = async (key: string, next: Record<string, unknown>) => {
    await callAdmin(target, 'remoteConfig.setOperatorValue', { key, valueJson: Object.keys(next).length > 0 ? next : null })
    await reloadOpValues()
  }

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      await Promise.all([reloadRows(), reloadOpValues()])
    } finally {
      setLoading(false)
    }
  }, [reloadRows, reloadOpValues])

  useEffect(() => { void reload() }, [reload])

  const draftOf = (key: string) => drafts.find((d) => d.object_name === key)

  const effectiveOf = (key: string): Effective => {
    const d = draftOf(key)
    const row = rows.find((r) => r.key === key)
    if (d) {
      if (d.action === 'delete') return { value_json: row?.value_json ?? {}, enabled: row?.enabled ?? true, requires_auth: row?.requires_auth ?? false, deleted: true, pendingId: d.id }
      const p = d.params
      return {
        value_json: (p['value_json'] as Record<string, unknown>) ?? {},
        enabled: p['enabled'] !== false,
        requires_auth: p['requires_auth'] === true,
        deleted: false,
        pendingId: d.id,
      }
    }
    return { value_json: row?.value_json ?? {}, enabled: row?.enabled ?? true, requires_auth: row?.requires_auth ?? false, deleted: false, pendingId: null }
  }

  // 라이브 키는 정한 차례대로, 아직 대기(add) 중인 키는 그 뒤에 키 이름 순으로 보인다.
  const liveKeys = useMemo(() => [...rows].sort(byOrder).map((r) => r.key), [rows])
  const keys = useMemo(() => {
    const live = new Set(liveKeys)
    const added = Array.from(new Set(drafts.map((d) => d.object_name))).filter((k) => !live.has(k)).sort()
    return [...liveKeys, ...added]
  }, [liveKeys, drafts])
  const descriptionOf = (key: string) => rows.find((r) => r.key === key)?.description ?? null

  // 차례와 설명은 게임이 받는 값이 아니라 게시를 거치지 않고 바로 저장한다.
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [overKey, setOverKey] = useState<string | null>(null)
  const [reordering, setReordering] = useState(false)
  // 놓은 줄의 자리를 차지한다 — 아래로 끌면 그 줄 뒤, 위로 끌면 그 줄 앞.
  const drop = async (targetKey: string) => {
    const from = liveKeys.indexOf(dragKey ?? '')
    const to = liveKeys.indexOf(targetKey)
    setDragKey(null)
    setOverKey(null)
    if (from < 0 || to < 0 || from === to) return
    const next = [...liveKeys]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    // 실패하면 곧바로 앞 순서로 되돌리고 서버에서 다시 읽는다 — 서버엔 적용되고 응답만 끊겼을 수 있다.
    // 다시 읽기도 실패하면(오프라인) 되돌린 순서를 둔다.
    const before = rows
    setRows((prev) => prev.map((r) => ({ ...r, sort_order: next.indexOf(r.key) + 1 })))
    setReordering(true)
    try {
      await callAdmin(target, 'remoteConfig.reorder', { keys: next })
    } catch (e: unknown) {
      setRows(before)
      report(e, '순서를 저장하지 못했습니다.')
      try {
        setRows((await callAdmin<{ rows: ConfigRow[] }>(target, 'remoteConfig.list')).rows)
      } catch { /* 되돌린 순서를 그대로 둔다 — 오류 띠는 위에서 이미 보였다 */ }
    } finally {
      setReordering(false)
    }
  }

  const [descDraft, setDescDraft] = useState<{ key: string; text: string } | null>(null)
  const [descSaving, setDescSaving] = useState(false)
  const [descError, setDescError] = useState('')
  const descTooLong = (descDraft?.text.trim().length ?? 0) > DESCRIPTION_MAX
  const saveDescription = async () => {
    if (!descDraft || descTooLong) return
    setDescSaving(true)
    setDescError('')
    try {
      await callAdmin(target, 'remoteConfig.setDescription', { key: descDraft.key, description: descDraft.text.trim() })
      setDescDraft(null)
      await reloadRows()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setDescError(e instanceof Error ? e.message : '설명을 저장하지 못했습니다.')
    } finally {
      setDescSaving(false)
    }
  }

  // 필드 설명·차례 — 값과 달리 게시를 거치지 않는다. 차례는 줄을 놓는 순간, 설명은 필드 수정 창의 저장과 함께 저장한다.
  const [fieldSaving, setFieldSaving] = useState(false)
  const [fieldError, setFieldError] = useState('')
  const [dragField, setDragField] = useState<string | null>(null)
  const [overField, setOverField] = useState<string | null>(null)
  useEffect(() => { setFieldError('') }, [selectedKey])
  /** 저장하고 실패 사유를 돌려준다(성공이면 null). 화면에 먼저 반영하고 실패하면 되돌린다. */
  const saveFieldMeta = async (key: string, meta: FieldMeta[]): Promise<string | null> => {
    if (meta.length > FIELD_META_MAX) return `필드는 ${FIELD_META_MAX}개까지 적을 수 있습니다.`
    const before = rows
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, field_meta: meta.length ? meta : null } : r)))
    setFieldSaving(true)
    try {
      await callAdmin(target, 'remoteConfig.setFieldMeta', { key, meta })
      return null
    } catch (e: unknown) {
      setRows(before)
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return '로그인이 끊겼습니다.' }
      // 서버엔 적용되고 응답만 끊겼을 수 있다 — 키 순서처럼 서버에서 다시 읽어 맞춘다. 다시 읽기도 실패하면 되돌린 상태를 둔다.
      try {
        setRows((await callAdmin<{ rows: ConfigRow[] }>(target, 'remoteConfig.list')).rows)
      } catch { /* 되돌린 상태를 그대로 둔다 — 원래 오류를 돌려준다 */ }
      const msg = e instanceof Error ? e.message : ''
      return msg.includes('remote_config_field_meta_invalid') ? `설명은 한 줄, ${FIELD_DESCRIPTION_MAX}자 이내로 적어 주세요.` : msg || '저장하지 못했습니다.'
    } finally {
      setFieldSaving(false)
    }
  }

  const pendingItems: PendingItem[] = drafts.map((d) => ({ id: d.id, label: opLabel(d.feature, d.action), detail: d.object_name }))

  // 대기 변경을 버리면 그 키의 설명·차례에서 게시된 값에 없는 필드를 지운다 — 남기면 같은 이름을 다시 추가할 때
  // 그 하위 필드 설명이 되살아난다(변경 관리 화면에서 버린 것은 필드를 다시 추가할 때 정리한다 — ItemModal).
  const pruneFieldMeta = async (key: string) => {
    const row = rows.find((r) => r.key === key)
    if (!row?.field_meta?.length) return
    const live = fieldPaths(row.value_json)
    const kept = row.field_meta.filter((m) => live.has(m.path))
    if (kept.length === row.field_meta.length) return
    const failed = await saveFieldMeta(key, kept)
    if (failed) setFieldError(failed)
  }

  const discardOne = async (id: number) => {
    const draft = drafts.find((d) => d.id === id)
    setBusy(true)
    try {
      await callAdmin(target, 'schema.discardDraft', { id })
      await reloadDrafts()
    } catch (e: unknown) {
      report(e, '실패했습니다.')
      return
    } finally {
      setBusy(false)
    }
    if (draft) await pruneFieldMeta(draft.object_name)
  }

  const toggleMeta = async (key: string, field: 'enabled' | 'requires_auth') => {
    const eff = effectiveOf(key)
    setBusy(true)
    try {
      await callAdmin(target, 'remoteConfig.stageMeta', {
        key,
        enabled: field === 'enabled' ? !eff.enabled : eff.enabled,
        requiresAuth: field === 'requires_auth' ? !eff.requires_auth : eff.requires_auth,
      })
      await reloadDrafts()
    } catch (e: unknown) { report(e, '실패했습니다.') }
    finally { setBusy(false) }
  }

  // 확인 창에서 난 실패는 창 안에 띄운다 — 페이지 배너는 창 뒤에 가려 보이지 않는다.
  const reportInDialog = (e: unknown, fallback: string) => {
    if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
    setDialogError(e instanceof Error ? e.message : fallback)
  }

  const confirmDelete = async () => {
    setBusy(true)
    setDialogError('')
    try {
      await callAdmin(target, 'remoteConfig.stageDelete', { key: deleteKey })
      setDeleteKey('')
      if (selectedKey === deleteKey) setSelectedKey('')
      await reloadDrafts()
    } catch (e: unknown) { reportInDialog(e, '실패했습니다.') }
    finally { setBusy(false) }
  }

  const confirmDeleteItem = async () => {
    if (!deleteItemTarget || !selectedKey) return
    setBusy(true)
    setDialogError('')
    try {
      await callAdmin(target, 'remoteConfig.stageItemDelete', { key: selectedKey, itemKey: deleteItemTarget.itemKey })
      setDeleteItemTarget(null)
      await reloadDrafts()
    } catch (e: unknown) { reportInDialog(e, '실패했습니다.') }
    finally { setBusy(false) }
  }

  const selected = selectedKey ? effectiveOf(selectedKey) : null
  const selectedMeta = selectedKey ? rows.find((r) => r.key === selectedKey)?.field_meta ?? null : null
  const selectedFields = selected ? fieldRows(selected.value_json, selectedMeta) : []
  // 설명·차례를 저장할 때 화면(대기 값) 밖에서 남길 필드 — 게시된 값에 아직 있는 것만.
  const selectedLivePaths = fieldPaths(selectedKey ? rows.find((r) => r.key === selectedKey)?.value_json : null)
  const selectedItems: [string, unknown][] = selectedFields.filter((f) => f.depth === 0).map((f) => [f.name, f.value])
  // 게시 전인 키는 서버에 없어 설명·차례를 적을 곳이 없다.
  const fieldMetaEditable = !!selectedKey && liveKeys.includes(selectedKey) && !selected?.deleted
  const descriptionsOf = (meta: FieldMeta[] | null) => Object.fromEntries((meta ?? []).map((m) => [m.path, m.description ?? null]))

  const dropField = (to: string) => {
    const from = dragField
    setDragField(null)
    setOverField(null)
    if (!from || !selectedKey) return
    const moved = moveField(selectedFields, from, to)
    if (!moved) return
    setFieldError('')
    void saveFieldMeta(selectedKey, metaFrom(moved, descriptionsOf(selectedMeta), selectedMeta, selectedLivePaths)).then((failed) => { if (failed) setFieldError(failed) })
  }

  /**
   * 필드 수정·추가 창이 받는 설명 편집. 수정이면 그 필드 아래 하위 필드까지, 추가면 새 필드 하나.
   * 새 필드는 아직 값에 없어 목록 끝에 붙는다 — 게시되면 그 자리에 보인다.
   */
  const descriptionEditFor = (itemKey: string | null): DescriptionEdit | undefined => {
    if (!fieldMetaEditable || !selectedKey) return undefined
    const key = selectedKey
    return {
      subFields: itemKey ? selectedFields.filter((f) => f.path.startsWith(itemKey + '.')) : [],
      initial: Object.fromEntries((selectedMeta ?? []).map((m) => [m.path, m.description ?? ''])),
      save: (next) => {
        const merged = { ...descriptionsOf(selectedMeta), ...next }
        const meta = metaFrom(selectedFields, merged, selectedMeta, selectedLivePaths).map((m) =>
          m.path in next ? (next[m.path]!.trim() ? { path: m.path, description: next[m.path]!.trim() } : { path: m.path }) : m)
        for (const [path, d] of Object.entries(next)) {
          if (!meta.some((m) => m.path === path) && d.trim()) meta.push({ path, description: d.trim() })
        }
        return saveFieldMeta(key, meta)
      },
    }
  }
  const selectedOp = selectedKey ? opValues?.[selectedKey] ?? null : null
  const selectedOpItems = Object.entries(selectedOp?.value_json ?? {})
  // 테스트 플레이어 값은 게시된 키에만 붙는다 — 추가 대기 중인 키는 서버에 아직 없다.
  const opEditable = !!selectedKey && rows.some((r) => r.key === selectedKey) && opValues !== null

  const confirmOpDelete = async () => {
    if (!opDelete || !selectedKey) return
    setBusy(true)
    setDialogError('')
    try {
      const next = { ...(selectedOp?.value_json ?? {}) }
      delete next[opDelete.itemKey]
      await saveOpValue(selectedKey, next)
      setOpDelete(null)
    } catch (e: unknown) { reportInDialog(e, '실패했습니다.') }
    finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="원격 설정"
        description="게임 클라이언트가 읽는 키-값 설정을 관리합니다."
        actions={
          <>
            <RefreshButton onClick={() => void reload()} loading={loading} />
            <Button variant="primary" size="compact" onClick={() => setShowNew(true)}>
              <Plus className="w-4 h-4" />설정 추가
            </Button>
          </>
        }
      />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <PendingChanges items={pendingItems} onDiscard={(id) => void discardOne(id)} busy={busy} />

      <TableCard
        columns={[
          {
            // 아직 게시 전인 키는 서버에 없어 차례를 정할 수 없다 — 손잡이를 비운다.
            key: 'grip', header: '', kind: 'status', cell: (key) => (liveKeys.includes(key)
              ? <span className="text-neutral-400 cursor-grab active:cursor-grabbing" title="드래그해서 순서 바꾸기"><GripVertical className="w-4 h-4" /></span>
              : <span className="inline-block w-4" />),
          },
          {
            key: 'key', header: '키', kind: 'mono', cardTitle: true, cell: (key) => key,
          },
          {
            key: 'description', header: '설명', kind: 'text',
            cell: (key) => descriptionOf(key), full: (key) => descriptionOf(key) ?? '',
          },
          {
            key: 'status', header: '상태', kind: 'status', cell: (key) => {
              const eff = effectiveOf(key)
              return (
                <span className="inline-flex items-center gap-1.5">
                  {eff.requires_auth && <Tag tone="brand">인증 필요</Tag>}
                  {opValues?.[key] && <Tag>테스트 플레이어 값</Tag>}
                  {eff.pendingId != null && !eff.deleted && <Tag>대기 중</Tag>}
                  {eff.deleted
                    // 빨간 바탕은 글자 바깥으로 넓어진다 — 앞의 작은 표시와 바탕이 맞닿지 않게 그만큼 띄운다.
                    ? <span className="ml-1.5"><StatusText tone="bad">삭제 대기</StatusText></span>
                    : <StatusText tone={eff.enabled ? 'ok' : 'muted'}>{eff.enabled ? '활성' : '비활성'}</StatusText>}
                </span>
              )
            },
          },
          {
            key: 'count', header: '필드 수', kind: 'number',
            cell: (key) => Object.keys(effectiveOf(key).value_json).filter((k) => k !== '__meta').length.toLocaleString('ko-KR'),
          },
          {
            key: 'actions', header: '', kind: 'actions', cell: (key) => (
              <span className="inline-flex gap-1.5" onClick={(e) => e.stopPropagation()}>
                {/* 삭제 대기는 대기 변경 패널에서 취소한다 — 버튼 자리는 비워 줄마다 폭을 맞춘다. */}
                {effectiveOf(key).deleted ? <span className="inline-block w-7 h-7" /> : <button
                  onClick={() => { setDialogError(''); setDeleteKey(key) }}
                  title="설정 삭제"
                  aria-label="설정 삭제"
                  className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-red-50 text-neutral-400 hover:text-red-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>}
              </span>
            ),
          },
        ] satisfies Column<string>[]}
        rows={keys}
        rowKey={(key) => key}
        loading={loading}
        failed={loadFailed && keys.length === 0}
        emptyText="설정이 없습니다."
        onRowClick={(key) => setSelectedKey(key)}
        rowProps={(key) => (liveKeys.includes(key) ? {
          draggable: !reordering,
          onDragStart: (e) => { e.dataTransfer.effectAllowed = 'move'; setDragKey(key) },
          onDragOver: (e) => { if (dragKey == null) return; e.preventDefault(); if (overKey !== key) setOverKey(key) },
          onDrop: (e) => { e.preventDefault(); void drop(key) },
          onDragEnd: () => { setDragKey(null); setOverKey(null) },
        } : {})}
        rowClassName={(key) => [
          selectedKey === key || (overKey === key && dragKey !== key) ? 'bg-brand-soft hover:bg-brand-soft' : '',
          dragKey === key ? 'opacity-40' : '',
        ].join(' ') || undefined}
      />

      {selected && selectedKey && (
        <WhiteCard className="p-5 space-y-4">
          <CardHeader
            title={<span className="font-mono">{selectedKey}</span>}
            description={descriptionOf(selectedKey) ?? undefined}
            actions={
              <>
                {liveKeys.includes(selectedKey) && (
                  <Button variant="edit" size="compact" onClick={() => { setDescError(''); setDescDraft({ key: selectedKey, text: descriptionOf(selectedKey) ?? '' }) }}>
                    <Pencil className="w-3.5 h-3.5" />설명 바꾸기
                  </Button>
                )}
                <RefreshButton onClick={() => void Promise.all([reload(), reloadDrafts()])} />
              </>
            }
          />

          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={selected.enabled} disabled={busy || selected.deleted} onChange={() => void toggleMeta(selectedKey, 'enabled')} className="rounded" />
              활성
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={selected.requires_auth} disabled={busy || selected.deleted} onChange={() => void toggleMeta(selectedKey, 'requires_auth')} className="rounded" />
              인증 필요
            </label>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-neutral-800">필드</span>
            <Button variant="primary" size="compact" onClick={() => setItemModal({ itemKey: null, value: undefined })} disabled={selected.deleted}>
              <Plus className="w-3.5 h-3.5" />필드 추가
            </Button>
          </div>

          {fieldError && <p className="text-sm text-red-600">{fieldError}</p>}

          <DataTable
            columns={[
              {
                key: 'grip', header: '', kind: 'status', cell: () => (fieldMetaEditable
                  ? <span className="text-neutral-400 cursor-grab active:cursor-grabbing" title="드래그해서 순서 바꾸기"><GripVertical className="w-4 h-4" /></span>
                  : <span className="inline-block w-4" />),
              },
              {
                key: 'name', header: '필드명', kind: 'mono',
                cell: (f) => <span style={{ paddingLeft: f.depth * 16 }}>{f.name}</span>,
              },
              {
                key: 'description', header: '설명', kind: 'text',
                // 설명은 그 필드(하위 필드는 맨 위 필드)의 수정 창에서 값과 함께 고친다.
                cell: (f) => descriptionAt(selectedMeta, f.path),
                full: (f) => descriptionAt(selectedMeta, f.path) ?? '',
              },
              {
                key: 'value', header: '값', kind: 'text',
                // 묶음(하위 필드가 있는 객체)은 아래 줄에 펼쳐 보이므로 값을 다시 적지 않는다.
                cell: (f) => (f.hasChildren ? <span /> : <span className="font-mono text-xs text-neutral-600">{formatItemValue(f.value)}</span>),
                full: (f) => (f.hasChildren ? '' : formatItemValue(f.value)),
              },
              {
                // 값 바꾸기·지우기는 맨 위 필드 단위로 게시 흐름을 탄다 — 하위 필드 줄은 자리만 비워 둔다.
                key: 'actions', header: '', kind: 'actions', cell: (f) => (f.depth > 0 ? <span className="inline-block w-[3.75rem]" /> : (
                  <span className="inline-flex gap-1.5">
                    <button onClick={() => setItemModal({ itemKey: f.name, value: f.value })} disabled={selected.deleted} title="필드 수정" aria-label="필드 수정" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700 disabled:opacity-40">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => { setDialogError(''); setDeleteItemTarget({ itemKey: f.name, value: f.value }) }} disabled={selected.deleted || busy} title="필드 삭제" aria-label="필드 삭제" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-red-50 text-neutral-400 hover:text-red-500 disabled:opacity-40">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </span>
                )),
              },
            ] satisfies Column<FieldRow>[]}
            rows={selectedFields}
            rowKey={(f) => f.path}
            emptyText="필드가 없습니다."
            rowProps={(f) => (fieldMetaEditable ? {
              draggable: !fieldSaving,
              onDragStart: (e) => { e.dataTransfer.effectAllowed = 'move'; setDragField(f.path) },
              onDragOver: (e) => {
                const from = selectedFields.find((x) => x.path === dragField)
                if (!from || from.parent !== f.parent) return
                e.preventDefault()
                if (overField !== f.path) setOverField(f.path)
              },
              onDrop: (e) => { e.preventDefault(); dropField(f.path) },
              onDragEnd: () => { setDragField(null); setOverField(null) },
            } : {})}
            rowClassName={(f) => [
              overField === f.path && dragField !== f.path ? 'bg-brand-soft hover:bg-brand-soft' : '',
              dragField === f.path || (!!dragField && f.path.startsWith(dragField + '.')) ? 'opacity-40' : '',
            ].join(' ') || undefined}
          />

          <div className="border-t border-neutral-200 pt-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-neutral-800">테스트 플레이어 값</div>
                <p className="text-xs text-neutral-500 mt-0.5">
                  원격 설정 미리 받기 권한이 있는 테스트 플레이어만 같은 이름의 필드를 이 값으로 받습니다. 저장하면 게시 없이 곧바로 반영됩니다.
                </p>
              </div>
              <Button variant="primary" size="compact" className="shrink-0" disabled={!opEditable || busy}
                onClick={() => setOpModal({ itemKey: null, value: undefined })}>
                <Plus className="w-3.5 h-3.5" />값 추가
              </Button>
            </div>
            <DataTable
              columns={[
                { key: 'name', header: '필드명', kind: 'mono', cell: ([k]) => k },
                {
                  key: 'value', header: '값', kind: 'text',
                  cell: ([, v]) => <span className="font-mono text-xs text-neutral-600">{formatItemValue(v)}</span>,
                  full: ([, v]) => formatItemValue(v),
                },
                {
                  key: 'actions', header: '', kind: 'actions', cell: ([k, v]) => (
                    <span className="inline-flex gap-1.5">
                      <button onClick={() => setOpModal({ itemKey: k, value: v })} disabled={!opEditable || busy} title="값 수정" aria-label="값 수정" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700 disabled:opacity-40">
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => { setDialogError(''); setOpDelete({ itemKey: k, value: v }) }} disabled={!opEditable || busy} title="값 삭제" aria-label="값 삭제" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-red-50 text-neutral-400 hover:text-red-500 disabled:opacity-40">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ),
                },
              ] satisfies Column<[string, unknown]>[]}
              rows={selectedOpItems}
              rowKey={([k]) => k}
              failed={opValues === null}
              emptyText={rows.some((r) => r.key === selectedKey) ? '테스트 플레이어 값이 없습니다.' : '게시한 뒤에 테스트 플레이어 값을 넣을 수 있습니다.'}
            />
            {selectedOp && (
              <LastEdited at={selectedOp.updated_at} by={selectedOp.updated_by} />
            )}
          </div>
        </WhiteCard>
      )}

      {descDraft && (
        <EditDialog
          title="설명 바꾸기"
          description={<span className="font-mono">{descDraft.key}</span>}
          busy={descSaving}
          error={descError || undefined}
          onClose={() => setDescDraft(null)}
          footer={<>
            <Button onClick={() => setDescDraft(null)} disabled={descSaving}>취소</Button>
            <Button variant="primary" onClick={() => void saveDescription()} disabled={descSaving || descTooLong}>저장</Button>
          </>}
        >
          <div className="space-y-1">
            <input value={descDraft.text} onChange={(e) => setDescDraft({ ...descDraft, text: e.target.value })} autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter') void saveDescription() }}
              className={`${descTooLong ? dangerInputCls : inputCls} w-full`} />
            <p className={`text-xs ${descTooLong ? 'text-red-600' : 'text-neutral-500'}`}>
              {descTooLong ? `${DESCRIPTION_MAX}자 이내로 적어 주세요.` : '게시 없이 바로 바뀝니다. 비우면 설명이 지워집니다.'}
            </p>
          </div>
        </EditDialog>
      )}

      {opModal && selectedKey && (
        <ItemModal
          target={target}
          onUnauthenticated={onUnauthenticated}
          configKey={selectedKey}
          itemKey={opModal.itemKey}
          currentValue={opModal.value}
          existingKeys={selectedOpItems.map(([k]) => k)}
          titles={{ add: '테스트 플레이어 값 추가', edit: '테스트 플레이어 값 수정' }}
          save={(k, v) => saveOpValue(selectedKey, { ...(selectedOp?.value_json ?? {}), [k]: v })}
          onClose={() => setOpModal(null)}
          onSaved={() => setOpModal(null)}
        />
      )}

      <ConfirmDialog
        open={!!opDelete}
        title="값을 지울까요?"
        confirmLabel="삭제"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirmOpDelete()}
        onCancel={() => setOpDelete(null)}
        description="테스트 플레이어도 곧바로 일반 플레이어와 같은 값을 받습니다."
      >
        {opDelete && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">
            <div className="text-xs text-neutral-500 font-mono">{selectedKey}</div>
            <div className="mt-1 font-mono text-neutral-800">{opDelete.itemKey}</div>
            <div className="mt-1 font-mono text-xs text-neutral-600 break-all">{formatItemValue(opDelete.value)}</div>
          </div>
        )}
      </ConfirmDialog>

      {showNew && (
        <NewConfigModal
          target={target}
          onUnauthenticated={onUnauthenticated}
          existingKeys={keys}
          keysReady={!loading && !loadFailed && allDrafts !== null}
          onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); void reloadDrafts() }} />
      )}

      {itemModal && selectedKey && (
        <ItemModal
          target={target}
          onUnauthenticated={onUnauthenticated}
          configKey={selectedKey}
          itemKey={itemModal.itemKey}
          currentValue={itemModal.value}
          existingKeys={selectedItems.map(([k]) => k)}
          {...(descriptionEditFor(itemModal.itemKey) ? { descriptions: descriptionEditFor(itemModal.itemKey)! } : {})}
          onClose={() => setItemModal(null)}
          onSaved={() => { setItemModal(null); void reloadDrafts() }}
        />
      )}

      <ConfirmDialog
        open={!!deleteKey}
        title="설정 삭제"
        confirmLabel="삭제"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteKey('')}
        description="게시하면 이 키와 모든 필드가 삭제됩니다. 변경 관리에서 게시 전까지는 되돌릴 수 있습니다."
      >
        <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm font-mono">{deleteKey}</div>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!deleteItemTarget}
        title="필드 삭제"
        confirmLabel="삭제"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirmDeleteItem()}
        onCancel={() => setDeleteItemTarget(null)}
        description="게시하면 이 필드가 삭제됩니다. 변경 관리에서 게시 전까지는 되돌릴 수 있습니다."
      >
        {deleteItemTarget && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">
            <div className="text-xs text-neutral-500 font-mono">{selectedKey}</div>
            <div className="mt-1 font-mono text-neutral-800">{deleteItemTarget.itemKey}</div>
            <div className="mt-1 font-mono text-xs text-neutral-600 break-all">{formatItemValue(deleteItemTarget.value)}</div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}

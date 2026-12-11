import { useState, useEffect, useCallback } from 'react'
import { RotateCcw, Trash2, Send, Loader2, AlertTriangle } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { usePendingChanges, type DraftRow } from '../lib/pendingChanges'
import { isAutoLabel, opLabel } from '../lib/schemaLabels'
import { pgTypeLabel as typeText } from '../lib/schemaLabels'
import { displayFieldType } from '../lib/fieldType'
import { PageHeader } from '../components/ui/PageHeader'
import { inputCls } from '../components/ui/Input'
import { CardHeader, WhiteCard } from '../components/ui/Card'
import { InfoList } from '../components/ui/InfoList'
import { DataTable, TableCard } from '../components/ui/DataTable'
import { Pairs } from '../components/ui/Pairs'
import { StatusText, Tag, Tags } from '../components/ui/StatusText'
import { Spaced } from '../components/ui/Spaced'
import { formatCount, formatDateTime } from '../components/ui/format'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { EditDialog } from '../components/ui/EditDialog'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { Button } from '../components/ui/Button'
import { own } from '../lib/own'

type VersionRow = {
  id: number
  published_at: string
  operator: string | null
  label: string | null
  reversible: boolean
  status: string
  reverted_at: string | null
  reverted_by: string | null
  op_count: number
  ops: Array<{ feature: string; action: string; object_name: string; reversible: boolean }>
}

const isDestructive = (feature: string, action: string) =>
  action === 'drop' || (feature === 'leaderboard_table' && action === 'delete')

// 대기 중 변경의 params(내부 payload)를 운영자가 읽기 쉬운 한글 요약으로 바꾼다.
// 작업·대상 열에 이미 나오는 값은 빼고, 그 작업에서 실제로 의미 있는 것만 남긴다.
const SCOPE_TEXT: Record<string, string> = { global: '전체 통합', server: '서버별' }
const RECORD_TEXT: Record<string, string> = { highest: '최고', lowest: '최저', last: '최신', sum: '누적' }
const ROTATION_TEXT: Record<string, string> = {
  none: '초기화 없음', daily: '일간 초기화', weekly: '주간 초기화',
  monthly: '월간 초기화', custom: '주기 직접 지정',
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))

// 기본값 SQL(`'abc'`, now())을 운영자가 읽는 말로.
function defaultSqlText(def: string): string {
  if (def === 'now()') return '저장되는 시각'
  if (def === 'CURRENT_DATE') return '저장되는 날짜'
  if (def === 'true') return '참'
  if (def === 'false') return '거짓'
  const quoted = def.match(/^'([\s\S]*)'(?:::\S+)?$/)
  if (quoted?.[1] === '') return '(빈 글자)'
  return quoted?.[1] !== undefined ? quoted[1].replace(/''/g, "'") : def
}

// 필드 추가·수정 — 타입과 기본값만 보여주면 충분하다.
// 리스트·딕셔너리 타입(field_type)은 화면 이름(Dictionary<K, V> 등)으로 — 묶음 데이터 필드는 기본값을 고치지 않아 기본값은 빼고 타입만 보인다.
function fieldSummary(params: Record<string, unknown>, action: string): string[] {
  const def = params['default_sql']
  const defText = def === null || def === undefined || def === '' ? '기본값 없음' : `기본값 ${defaultSqlText(str(def))}`
  const hasType = 'field_type' in params
  const fieldType = params['field_type']
  if (action === 'update') {
    if (!hasType) return [`${defText}으로 변경`]
    const typePart = fieldType === null || fieldType === '' ? '타입 지움' : `타입 ${displayFieldType(str(fieldType))} 지정`
    return params['nullable'] === true ? [typePart] : [`${defText}으로 변경`, typePart]
  }

  if (hasType && fieldType) return [displayFieldType(str(fieldType))]
  const parts: string[] = []
  if (params['coltype']) parts.push(typeText(str(params['coltype'])))
  parts.push(defText)
  return parts
}

// 리더보드 생성·수정 — 이름과 핵심 설정만.
function tableSummary(params: Record<string, unknown>): string[] {
  const parts: string[] = []
  if (params['display_name']) parts.push(str(params['display_name']))
  if (params['scope']) parts.push(own(SCOPE_TEXT, str(params['scope'])) ?? str(params['scope']))
  if (params['record_type']) parts.push(own(RECORD_TEXT, str(params['record_type'])) ?? str(params['record_type']))
  if (params['rotation']) parts.push(own(ROTATION_TEXT, str(params['rotation'])) ?? str(params['rotation']))
  if (params['is_active'] === false) parts.push('사용 중지')
  return parts
}

// 요약 한 조각. 이름이 있으면 "이름 값" 쌍(Pairs), 없으면 그 글 하나.
type SumItem = { label?: string; value: string }

// 마우스를 올리면 보이는 글 — 한 줄에 한 조각.
const summaryText = (items: SumItem[]) => items.map((i) => (i.label ? `${i.label} ${i.value}` : i.value)).join('\n')

function SummaryView({ items, wrap = false }: { items: SumItem[]; wrap?: boolean }) {
  if (!items.some((i) => i.label)) return <Spaced items={items.map((i) => i.value)} />
  return <Pairs wrap={wrap} items={items.map((i) => ({ label: i.label ?? '', value: i.value }))} />
}

// 아직 전용 요약이 없는 기능은 대상과 겹치는 키만 걸러 남긴다.
function genericSummary(params: Record<string, unknown>): SumItem[] {
  const skip = new Set(['colname', 'code', 'key', 'name'])
  return Object.entries(params ?? {})
    .filter(([k, v]) => !skip.has(k) && v !== null && v !== undefined && v !== '')
    .map(([k, v]) => ({ label: k, value: typeof v === 'object' ? JSON.stringify(v) : String(v) }))
}

type LiveConfig = { key: string; value_json: Record<string, unknown>; enabled: boolean; requires_auth: boolean }

const configItems = (vj: unknown) =>
  Object.entries((vj ?? {}) as Record<string, unknown>).filter(([k]) => k !== '__meta')

function valueText(v: unknown): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

// 원격 설정 — 스테이징이 키 단위 스냅샷이라, 지금 게임에 나가는 값과 비교해 바뀌는 필드만 보여 준다.
// 지금 값을 못 받았으면(live === undefined) 게시 후 상태만 요약한다.
function configSummary(params: Record<string, unknown>, live: LiveConfig | null | undefined): SumItem[] {
  const next = configItems(params['value_json'])
  const enabled = params['enabled'] !== false
  const requiresAuth = !!params['requires_auth']
  if (live === undefined) {
    return [
      { value: next.length === 0 ? '필드 없음' : `필드 ${next.length}개` },
      { value: enabled ? '활성' : '비활성' },
      { value: requiresAuth ? '인증 필요' : '인증 불필요' },
    ]
  }

  const before = new Map(configItems(live?.value_json))
  const parts: SumItem[] = []
  if (!live) parts.push({ value: '새 설정' })
  for (const [k, v] of next) {
    if (!before.has(k)) parts.push({ label: `${k} 추가`, value: valueText(v) })
    else if (JSON.stringify(before.get(k)) !== JSON.stringify(v)) parts.push({ label: k, value: `${valueText(before.get(k))} → ${valueText(v)}` })
    before.delete(k)
  }
  for (const k of before.keys()) parts.push({ label: k, value: '삭제' })
  if (live && live.enabled !== enabled) parts.push({ value: enabled ? '활성으로' : '비활성으로' })
  if (live && live.requires_auth !== requiresAuth) parts.push({ value: requiresAuth ? '인증 필요로' : '인증 불필요로' })
  return parts.length === 0 ? [{ value: '바뀌는 값 없음' }] : parts
}

function formatSummary(
  feature: string,
  action: string,
  params: Record<string, unknown>,
  liveConfig?: LiveConfig | null,
): SumItem[] {
  const p = params ?? {}
  const one = (value: string): SumItem[] => (value ? [{ value }] : [])
  const many = (values: string[]): SumItem[] => values.filter(Boolean).map((value) => ({ value }))
  if (feature === 'remote_config') {
    if (action === 'delete') return one('설정과 모든 필드 삭제')
    return configSummary(p, liveConfig)
  }
  if (feature === 'leaderboard_field') {
    if (action === 'attach') return one(`${str(p['code'])} 리더보드에서 사용으로 변경`)
    if (action === 'detach') return one(`${str(p['code'])} 리더보드에서 사용 안 함으로 변경`)
    if (action === 'drop') return one('필드 목록에서 삭제')
    return many(fieldSummary(p, action))
  }
  if (feature === 'user_data_field') {
    if (action === 'drop') return one('필드 목록에서 삭제')
    return many(fieldSummary(p, action))
  }
  if (feature === 'leaderboard_table') {
    if (action === 'delete') return one('리더보드와 기록 전체 삭제')
    return many(tableSummary(p))
  }
  return genericSummary(p)
}

export default function SchemaChanges({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const { drafts: draftsOrNull, error: draftsError, reload: reloadDrafts } = usePendingChanges()
  const drafts = draftsOrNull ?? []
  // 아직 못 불러왔고(null) 실패한 적도 없을 때만 로딩으로 본다 — 실패했으면 로딩을 멈추고
  // 아래 에러 배너로 알린다. 안 그러면 인증 외 사유로 계속 실패할 때 스피너만 영원히 돈다.
  const draftLoading = draftsOrNull === null && !draftsError
  const [versions, setVersions] = useState<VersionRow[]>([])
  const [versionsLoading, setVersionsLoading] = useState(true)
  const [versionsFailed, setVersionsFailed] = useState(false)
  const draftFailed = draftsOrNull === null && !!draftsError

  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [showPublish, setShowPublish] = useState(false)
  const [askDiscardAll, setAskDiscardAll] = useState(false)
  const [revertTarget, setRevertTarget] = useState<VersionRow | null>(null)
  const [error, setError] = useState('')
  // 확인 창 안에서 난 실패. 페이지 배너는 창의 어두운 배경에 가려 보이지 않는다.
  const [dialogError, setDialogError] = useState('')

  const reportInDialog = (e: unknown, fallback: string) => {
    if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
    setDialogError(e instanceof Error ? e.message : fallback)
  }

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) {
        onUnauthenticated()
        return
      }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  // 대기 중 변경 조회가 실패하면(인증 실패 제외) 공유 컨텍스트가 조용히 삼키지 않고 여기로
  // 넘겨준다 — 이 화면의 기존 에러 배너에 그대로 실어 보여준다.
  useEffect(() => {
    if (draftsError) setError(draftsError)
  }, [draftsError])

  const reloadVersions = useCallback(async () => {
    setVersionsLoading(true)
    try {
      const v = await callAdmin<{ rows: VersionRow[] }>(target, 'schema.getVersions')
      setVersions(v.rows)
      setVersionsFailed(false)
    } catch (e: unknown) {
      setVersionsFailed(true)
      report(e, '불러오지 못했습니다.')
    } finally {
      setVersionsLoading(false)
    }
  }, [target, report])

  useEffect(() => { void reloadVersions() }, [reloadVersions])
  useEffect(() => { void reloadDrafts() }, [reloadDrafts])

  // 원격 설정 대기 변경을 지금 값과 비교하려고 받는다. 못 받으면 비교 없이 요약만 보인다.
  const hasConfigDraft = drafts.some((d) => d.feature === 'remote_config')
  const [liveConfigs, setLiveConfigs] = useState<Map<string, LiveConfig> | null>(null)
  useEffect(() => {
    if (!hasConfigDraft) return
    let alive = true
    callAdmin<{ rows: LiveConfig[] }>(target, 'remoteConfig.list')
      .then((r) => { if (alive) setLiveConfigs(new Map(r.rows.map((c) => [c.key, c]))) })
      .catch(() => { if (alive) setLiveConfigs(null) })
    return () => { alive = false }
  }, [target, hasConfigDraft, drafts])
  const liveConfigOf = (key: string): LiveConfig | null | undefined =>
    liveConfigs ? liveConfigs.get(key) ?? null : undefined
  const draftSummaryItems = (d: DraftRow) => formatSummary(d.feature, d.action, d.params, liveConfigOf(d.object_name))
  const opsSummaryOf = (v: VersionRow) => {
    const ops = (v.ops ?? []).map((o) => opLabel(o.feature, o.action))
    return ops.length ? <Tags items={ops} /> : null
  }

  const hasDestructiveDraft = drafts.some((d) => isDestructive(d.feature, d.action))
  const summaryOf = (rows: DraftRow[]) => Array.from(new Set(rows.map((d) => opLabel(d.feature, d.action)))).join(', ')
  const draftSummary = summaryOf(drafts)

  // 게시와 전체 취소는 화면에 보이는 목록이 아니라 서버에 쌓인 변경 전부에 적용된다.
  // 창을 열기 전에 새로 받아, 다른 운영자가 담은 변경도 보고 결정하게 한다.
  const refreshBeforeDialog = async (): Promise<DraftRow[] | null> => {
    setDialogError('')
    setBusy(true)
    const fresh = await reloadDrafts()
    setBusy(false)
    if (!fresh) setError('대기 중 변경을 불러오지 못했습니다.')
    return fresh && fresh.length > 0 ? fresh : null
  }

  const doPublish = async () => {
    if (drafts.length === 0) return
    setBusy(true)
    setDialogError('')
    try {
      await callAdmin(target, 'schema.publish', { label: label.trim() || null })
      setLabel('')
      setShowPublish(false)
      await Promise.all([reloadDrafts(), reloadVersions()])
    } catch (e: unknown) {
      reportInDialog(e, '게시에 실패했습니다.')
    } finally { setBusy(false) }
  }

  const openPublish = async () => {
    const fresh = await refreshBeforeDialog()
    if (!fresh) return
    // 이름은 사람이 넣을 때만 남긴다 — 비우면 이력에 변경 종류가 태그로 보인다.
    setLabel('')
    setShowPublish(true)
  }

  const openDiscardAll = async () => {
    if (await refreshBeforeDialog()) setAskDiscardAll(true)
  }

  const discardOne = async (id: number) => {
    setBusy(true)
    try {
      await callAdmin(target, 'schema.discardDraft', { id })
      await reloadDrafts()
    } catch (e: unknown) {
      report(e, '실패했습니다.')
    } finally { setBusy(false) }
  }

  const confirmDiscardAll = async () => {
    setBusy(true)
    setDialogError('')
    try {
      await callAdmin(target, 'schema.discardDraft', {})
      setAskDiscardAll(false)
      await reloadDrafts()
    } catch (e: unknown) {
      reportInDialog(e, '실패했습니다.')
    } finally { setBusy(false) }
  }

  const confirmRevert = async () => {
    if (!revertTarget) return
    setBusy(true)
    setDialogError('')
    try {
      await callAdmin(target, 'schema.revertVersion', { versionId: revertTarget.id })
      setRevertTarget(null)
      await Promise.all([reloadDrafts(), reloadVersions()])
    } catch (e: unknown) {
      reportInDialog(e, '되돌리기에 실패했습니다.')
    } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="변경 관리"
        description="다른 화면에서 준비한 변경을 모아 게시하고 되돌립니다."
      />

      <ErrorBanner message={error} onDismiss={() => setError('')} />

      <WhiteCard>
        <div className="border-b border-neutral-100 p-5 pb-3">
          <CardHeader
            title={<>대기 중 변경 <span className="text-xs font-normal text-neutral-400">{drafts.length}건</span></>}
            description="게시하면 실제로 반영될 변경을 봅니다."
            actions={<>
            <Button variant="outline" size="compact"
              onClick={() => { void openDiscardAll() }}
              disabled={busy || drafts.length === 0}
            >
              전체 취소
            </Button>
            <Button variant="primary" size="compact"
              onClick={() => { void openPublish() }}
              disabled={busy || drafts.length === 0}
            >
              <Send className="w-3.5 h-3.5" />
              게시
            </Button>
            </>}
          />
        </div>
        {hasDestructiveDraft && (
          <div className="flex items-center gap-2 px-5 py-2 bg-amber-50 border-b border-amber-100 text-xs text-amber-700">
            <AlertTriangle className="w-3.5 h-3.5" />
            삭제 작업이 포함돼 있습니다. 게시 후에는 자동 되돌리기가 불가하며 데이터가 사라집니다.
          </div>
        )}
        <DataTable
          columns={[
            {
              key: 'op', header: '작업', kind: 'name',
              cell: (d) => <span className={isDestructive(d.feature, d.action) ? 'text-red-600' : ''}>{opLabel(d.feature, d.action)}</span>,
            },
            { key: 'target', header: '대상', kind: 'mono', cell: (d) => d.object_name },
            {
              key: 'summary', header: '내용', kind: 'text',
              full: (d) => summaryText(draftSummaryItems(d)),
              cell: (d) => { const s = draftSummaryItems(d); return s.length ? <SummaryView items={s} /> : null },
            },
            {
              key: 'actions', header: '', kind: 'actions', cell: (d) => (
                <Button variant="dangerOutline" size="sm" disabled={busy}
                  onClick={(e) => { e.stopPropagation(); void discardOne(d.id) }}
                >
                  <Trash2 className="w-3 h-3" />취소
                </Button>
              ),
            },
          ]}
          rows={drafts}
          rowKey={(d) => String(d.id)}
          loading={draftLoading}
          failed={draftFailed}
          emptyText="대기 중 변경이 없습니다. 각 관리 화면에서 변경을 담으세요."
          // 원격 설정은 바뀌는 필드가 여럿이라 한 줄에 다 안 들어간다 — 눌러서 전부 본다.
          expand={(d) => {
            if (d.feature !== 'remote_config') return null
            const s = draftSummaryItems(d)
            return s.length ? <SummaryView items={s} wrap /> : null
          }}
        />
      </WhiteCard>

      <TableCard
        title="게시 이력"
        description="게시한 변경을 버전마다 보고 되돌립니다."
        columns={[
          { key: 'id', header: '버전', kind: 'name', cell: (v) => `#${v.id}` },
          { key: 'at', header: '게시 시각', kind: 'datetime', sortValue: (v) => v.published_at, cell: (v) => formatDateTime(v.published_at) },
          { key: 'label', header: '이름', kind: 'text', cell: (v) => (v.label && !isAutoLabel(v.label) ? v.label : opsSummaryOf(v)) || null },
          { key: 'operator', header: '게시자', kind: 'name', cell: (v) => v.operator },
          { key: 'count', header: '변경 수', kind: 'number', cell: (v) => formatCount(v.op_count) },
          {
            key: 'status', header: '상태', kind: 'status', cell: (v) =>
              v.status === 'reverted' ? (
                <span title={v.reverted_at ? `${formatDateTime(v.reverted_at)}${v.reverted_by ? `\n${v.reverted_by}` : ''}` : undefined}>
                  <StatusText tone="muted">되돌림</StatusText>
                </span>
              ) : v.reversible ? (
                <StatusText tone="ok">게시됨</StatusText>
              ) : (
                <span className="inline-flex items-center gap-1.5"><StatusText tone="warn">게시됨</StatusText><Tag>되돌리기 불가</Tag></span>
              ),
          },
          {
            key: 'actions', header: '', kind: 'actions', cell: (v) => {
              const reverted = v.status === 'reverted'
              return (
                <Button variant="outline" size="sm"
                  onClick={() => { setDialogError(''); setRevertTarget(v) }}
                  disabled={busy || reverted || !v.reversible}
                  title={!v.reversible ? '삭제 작업이 포함돼 되돌릴 수 없습니다' : reverted ? '이미 되돌림' : '되돌리기'}
                >
                  <RotateCcw className="w-3 h-3" /> 되돌리기
                </Button>
              )
            },
          },
        ]}
        rows={versions}
        rowKey={(v) => String(v.id)}
        loading={versionsLoading}
        failed={versionsFailed}
        emptyText="게시된 버전이 없습니다."
      />

      {/* 게시 확인 모달 — 이름은 여기서 선택 입력 */}
      {showPublish && (
        <EditDialog
          title="변경 게시"
          busy={busy}
          onClose={() => setShowPublish(false)}
          error={dialogError || undefined}
          footer={<>
            <Button variant="outline" onClick={() => setShowPublish(false)} disabled={busy}>취소</Button>
            <Button variant="primary" onClick={() => { void doPublish() }} disabled={busy}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              게시
            </Button>
          </>}
        >
              <p className="text-sm text-neutral-700">
                대기 중 변경 <b>{drafts.length}건</b>을 라이브에 적용합니다.
              </p>
              {hasDestructiveDraft && (
                <div className="flex items-start gap-2 rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-700">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>삭제 작업이 포함돼 있습니다. 게시 후에는 자동 되돌리기가 불가하며 데이터가 사라집니다.</span>
                </div>
              )}
              <div>
                <label className="block text-xs text-neutral-500 mb-1">게시 이름</label>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  autoFocus
                  className={inputCls + ' w-full'}
                />
                <p className="mt-1 text-xs text-neutral-400">비우면 게시 이력에 변경 종류가 보입니다.</p>
              </div>
        </EditDialog>
      )}

      <ConfirmDialog
        open={askDiscardAll}
        title="변경 모두 취소"
        confirmLabel="모두 취소"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirmDiscardAll()}
        onCancel={() => setAskDiscardAll(false)}
        description={`아직 게시하지 않은 변경 ${drafts.length}건이 사라집니다. 이미 게시된 것은 그대로입니다.`}
      >
        {draftSummary && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-700">
            {draftSummary}
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!revertTarget}
        title="버전 되돌리기"
        confirmLabel="되돌리기"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirmRevert()}
        onCancel={() => setRevertTarget(null)}
        description="이 버전에서 적용한 변경을 되돌립니다. 되돌린 뒤에는 다시 게시해야 원래대로 돌아갑니다."
      >
        {revertTarget && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">
            <Spaced className="text-neutral-800" items={[`버전 #${revertTarget.id}`, revertTarget.label && !isAutoLabel(revertTarget.label) ? revertTarget.label : null]} />
            <InfoList className="mt-2" items={[
              { label: '게시 시각', value: formatDateTime(revertTarget.published_at) },
              { label: '게시한 사람', value: revertTarget.operator || null },
              { label: '변경', value: `${formatCount(revertTarget.op_count)}건` },
            ]} />
            {(revertTarget.ops ?? []).length > 0 && (
              <ul className="mt-2 space-y-0.5 text-xs text-neutral-700 max-h-48 overflow-auto">
                {revertTarget.ops.map((o, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="shrink-0">{opLabel(o.feature, o.action)}</span>
                    <span className="font-mono text-neutral-500 truncate">{o.object_name}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}

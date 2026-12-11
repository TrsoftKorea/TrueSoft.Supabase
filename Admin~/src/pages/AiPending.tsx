import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard, type TableSort } from '../components/ui/DataTable'
import { TableFooter, usePageSize } from '../components/ui/TableFooter'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { FilterBar, FilterField, RefreshButton } from '../components/ui/FilterBar'
import { Segmented } from '../components/ui/Segmented'
import { InfoList, type InfoItem } from '../components/ui/InfoList'
import { Pairs } from '../components/ui/Pairs'
import { Spaced } from '../components/ui/Spaced'
import { paramLabel, paramValueLabel } from '../lib/paramLabels'
import { StatusText, Tag, type Tone } from '../components/ui/StatusText'
import { Button } from '../components/ui/Button'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { PlayerLink } from '../components/ui/PlayerLink'
import { formatCount, formatDateTime, formatTotal } from '../components/ui/format'
import { AI_APPROVAL_LABEL } from '../../supabase/functions/admin-api/ai-actions'
import { own } from '../lib/own'
import { AccountNameList, AccountNamesProvider, collectAccountIds, useAccountNames } from '../lib/accountNames'
import { serverTargetLabel, useServerName } from '../lib/serverNames'
import { isoToLocalInput, timeZoneName, useGameTimeZone } from '../lib/gameTime'

export type PendingRow = {
  id: number
  action: string
  params: Record<string, unknown>
  snapshot: { accountId?: string; before?: Record<string, unknown> } | null
  requested_by: string
  requested_at: string
  status: 'pending' | 'running' | 'approved' | 'rejected' | 'failed'
  decided_by: string | null
  decided_at: string | null
  error: string | null
}
type ListData = { rows: PendingRow[]; total: number; pageSize: number }

const ACTION_NAME = AI_APPROVAL_LABEL

/**
 * 승인 대기 action 마다 실행될 인자 전부와 그 이름 — 승인하는 사람이 실행될 내용을 빠짐없이 보게.
 * scripts/check-ai-actions.mjs 가 ai-action-params.ts 의 실제 인자와 대조한다(빠지거나 없는 인자면 멈춤).
 * 한 action 은 한 줄로 쓴다 — 검사가 줄 단위로 읽는다. 여기 없는 인자는 공용 이름표(lib/paramLabels)로 보인다.
 */
export const REQUEST_FIELDS: Record<string, Record<string, string>> = {
  'mails.send': { mode: '대상', serverId: '서버', accountIds: '플레이어', title: '제목', content: '본문', localized: '언어별 문구', items: '아이템', category: '분류', expiresDays: '수령 기한', openForNew: '나중에 들어온 플레이어', push: '푸시', pushIsAd: '광고성 푸시' },
  'mails.createSchedule': { scheduleType: '발송 방식', scheduledAt: '예약 시각', repeatUnit: '반복', repeatDow: '요일', repeatDom: '날짜', repeatTime: '반복 시각', mode: '대상', serverId: '서버', accountIds: '플레이어', title: '제목', content: '본문', localized: '언어별 문구', items: '아이템', category: '분류', expiresDays: '수령 기한', openForNew: '나중에 들어온 플레이어', push: '푸시', pushIsAd: '광고성 푸시' },
  'coupons.create': { kind: '종류', title: '제목', content: '본문', code: '코드', prefix: '코드 앞부분', randomLen: '코드 길이', quantity: '수량', maxUses: '최대 사용 횟수', items: '아이템', category: '분류', expiresAt: '사용 기한', mailExpiresDays: '우편 수령 기한', isActive: '사용' },
  'chat.notice': { channelId: '채널', serverId: '서버', content: '내용' },
  'remoteConfig.setOperatorValue': { key: '키', valueJson: '값' },
  'game.settingsUpdate': { timeZone: '시간대', defaultLanguage: '기본 언어', withdrawalDelayDays: '탈퇴 유예', guestInactiveDays: '게스트 자동 삭제', webWithdrawal: '웹 계정 삭제', playnanoo: '플레이나누 병행' },
  'push.updateTrigger': { code: '상황', title: '제목', body: '본문', localized: '언어별 문구' },
  'push.updateAd': { titlePrefix: '제목 앞 표시', footer: '수신 거부 안내', localized: '언어별 문구' },
  'supportFaqs.upsert': { id: '질문 번호', categoryId: '분류', question: '질문', answer: '답', localized: '언어별 문구', sortOrder: '순서', isActive: '사용' },
  'supportFaqs.delete': { id: '질문 번호' },
  'supportFaqs.setActive': { id: '질문 번호', isActive: '사용' },
  'supportCategories.upsert': { id: '분류 번호', name: '이름', localized: '언어별 이름', sortOrder: '순서', isActive: '사용' },
  'supportCategories.setActive': { id: '분류 번호', isActive: '사용' },
  'friends.settingsUpdate': { maxFriends: '최대 친구 수', maxPendingSent: '보낸 요청 상한', requestCooldownSeconds: '요청 간격' },
  'matchLobby.settingsUpdate': { maxPendingInvitesReceived: '받는 초대 상한', inviteCooldownSeconds: '초대 간격', lobbyExpireMinutes: '로비 유지 시간' },
  'userData.update': { accountId: '계정 ID', patch: '바꿀 값' },
}
const STATUS: Record<PendingRow['status'], { tone: Tone; label: string }> = {
  pending: { tone: 'warn', label: '대기' },
  running: { tone: 'plain', label: '실행 중' },
  approved: { tone: 'ok', label: '승인' },
  rejected: { tone: 'muted', label: '거절' },
  failed: { tone: 'bad', label: '실패' },
}
// 승인 처리 중 admin-api 가 끊기면 running 으로 남는다. 실행됐는지 알 수 없어 다시 승인하지 못하게 두고 이름만 바꾼다.
const STALE_RUNNING_MS = 10 * 60_000
const statusOf = (r: PendingRow) =>
  r.status === 'running' && Date.now() - Date.parse(r.decided_at ?? r.requested_at) > STALE_RUNNING_MS
    ? { tone: 'bad' as Tone, label: '실행 결과 모름' }
    : own(STATUS, r.status) ?? { tone: 'plain' as Tone, label: '알 수 없음' }
const DOW_LABEL = ['일', '월', '화', '수', '목', '금', '토']
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

const text = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v))
/** 값 한 개를 글로 — 비었으면 「없음」(null·undefined 를 "null" 로 보이지 않게). */
const valueText = (v: unknown) => (v === null || v === undefined || v === '' ? '없음' : text(v))
/** 시각 글에 시간대(Z·+09:00)가 붙어 있는지 — 없으면 서버가 어느 시간대로 읽을지 정할 수 없어 거절한다. */
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/

/** 코드 대신 보일 이름 — 화면이 받아 둔 서버·채널 이름과 게임 시간대. 못 받았으면 코드·시각 그대로. */
export type RequestNames = { server: (code: string) => string; channel: (id: string) => string; tz: string | null }
const NO_NAMES: RequestNames = { server: (c) => c, channel: (c) => c, tz: null }

const items = (v: unknown): ReactNode => {
  const list = Array.isArray(v) ? (v as { key?: string; count?: number }[]) : []
  return list.length ? <span className="inline-flex flex-wrap gap-1.5">{list.map((it, i) => <Tag key={i}>{`${it.key ?? '?'} ×${it.count ?? 1}`}</Tag>)}</span> : '없음'
}
/** 언어별 문구 {"en": {"title": …, "content": …}} — 언어마다 한 줄, 값은 줄을 나눠 보인다. */
const localizedView = (v: unknown): ReactNode => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return valueText(v)
  const langs = Object.entries(v as Record<string, unknown>)
  if (!langs.length) return '없음'
  return (
    <span className="block space-y-1">
      {langs.map(([lang, body]) => (
        <span key={lang} className="flex items-start gap-1.5">
          <Tag>{lang}</Tag>
          <span className="whitespace-pre-wrap">
            {body && typeof body === 'object' ? Object.values(body as Record<string, unknown>).map(valueText).join('\n') : valueText(body)}
          </span>
        </span>
      ))}
    </span>
  )
}

// 한 줄을 다 쓰는 긴 값 — 좁은 칸에 넣으면 몇 글자마다 꺾인다.
const WIDE_KEYS = new Set(['content', 'answer', 'question', 'body', 'footer', 'localized', 'accountIds', 'items', 'valueJson'])

function fieldValue(key: string, v: unknown, action: string, names: RequestNames): ReactNode {
  if (v === null || v === undefined || v === '') return '없음'
  if (typeof v === 'boolean') return key === 'push' ? (v ? '보냄' : '안 보냄') : v ? '켬' : '끔'
  switch (key) {
    case 'serverId': return names.server(String(v))
    case 'channelId': return names.channel(String(v))
    case 'scheduledAt': {
      if (typeof v !== 'string') return text(v)
      if (!HAS_OFFSET.test(v)) return <StatusText tone="bad">{`${v} 시간대가 없어 실행되지 않습니다`}</StatusText>
      return names.tz ? `${isoToLocalInput(v, names.tz).replace('T', ' ')} ${timeZoneName(names.tz)} 기준` : formatDateTime(v)
    }
    case 'repeatTime': return names.tz ? `${text(v)} ${timeZoneName(names.tz)} 기준` : text(v)
    case 'repeatDow': return Array.isArray(v) ? v.map((d) => `${DOW_LABEL[Number(d)] ?? d}요일`).join(' ') : `${DOW_LABEL[Number(v)] ?? text(v)}요일`
    case 'items': return items(v)
    case 'localized': return localizedView(v)
    case 'accountIds': {
      const ids = Array.isArray(v) ? v.map(String) : []
      return <AccountNameList ids={ids} />
    }
    case 'content': case 'answer': case 'body': case 'footer': return <span className="whitespace-pre-wrap">{text(v)}</span>
  }
  if (typeof v === 'string' && ISO_TIME.test(v)) return formatDateTime(v)
  return typeof v === 'object' ? text(v) : paramValueLabel(key, text(v), action)
}

/**
 * 요청을 사람이 읽을 꼴로 — 실행될 인자 전부(REQUEST_FIELDS 순서, 그 밖의 인자는 이름 그대로 뒤에).
 * 플레이어 데이터 수정은 바꿀 칸마다 지금 값과 새 값.
 */
export function requestItems(r: Pick<PendingRow, 'action' | 'params' | 'snapshot'>, names: RequestNames = NO_NAMES): InfoItem[] {
  const p = r.params ?? {}
  const fields = own(REQUEST_FIELDS, r.action) ?? {}
  const keys = [...Object.keys(fields).filter((k) => Object.hasOwn(p, k)), ...Object.keys(p).filter((k) => !Object.hasOwn(fields, k))]
  return keys.flatMap((k): InfoItem[] => {
    if (r.action === 'userData.update' && k === 'patch') {
      const patch = (p['patch'] ?? {}) as Record<string, unknown>
      const before = (r.snapshot?.before ?? {}) as Record<string, unknown>
      return Object.keys(patch).map((f) => ({ label: f, value: `${valueText(Object.hasOwn(before, f) ? before[f] : null)} → ${valueText(patch[f])}` }))
    }
    if (r.action === 'userData.update' && k === 'accountId' && typeof p[k] === 'string') {
      return [{ label: own(fields, k) ?? paramLabel(k), value: <PlayerLink accountId={p[k] as string} name={null} /> }]
    }
    return [{ label: own(fields, k) ?? paramLabel(k), value: fieldValue(k, p[k], r.action, names), wide: WIDE_KEYS.has(k) }]
  })
}

/** 요청 한 줄 요약 — 제목·대상(대상 수)·아이템. 여러 건을 한꺼번에 처리하는 확인 창과 실패 줄이 쓴다. */
function requestBrief(r: PendingRow, names: RequestNames): ReactNode[] {
  const p = r.params ?? {}
  const str = (k: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : null)
  const out: ReactNode[] = []
  const title = str('title') ?? str('question') ?? str('code') ?? str('key')
  if (title) out.push(<span className="font-medium">{title}</span>)
  const mode = str('mode')
  if (mode === 'players') out.push(`플레이어 ${formatCount(Array.isArray(p['accountIds']) ? p['accountIds'].length : 0)}명`)
  else if (mode === 'server') out.push(serverTargetLabel(names.server(str('serverId') ?? '')))
  else if (mode) out.push(paramValueLabel('mode', mode))
  if (r.action === 'chat.notice') {
    out.push(names.channel(str('channelId') ?? ''))
    const content = str('content')
    if (content) out.push(content.length > 30 ? `${content.slice(0, 30)}…` : content)
  }
  if (r.action === 'userData.update') {
    const patch = p['patch'] && typeof p['patch'] === 'object' ? Object.keys(p['patch'] as object) : []
    out.push(<PlayerLink accountId={str('accountId')} name={null} />, `바꿀 값 ${formatCount(patch.length)}개`)
  }
  if (Array.isArray(p['items']) && p['items'].length) out.push(items(p['items']))
  // 제목·대상이 없는 요청(설정 바꾸기 등)은 짧은 값 몇 개로 — 빈 줄로 두면 무엇을 승인하는지 모른다.
  if (!out.length) {
    const short = requestItems(r, names).filter((i) => !i.wide).slice(0, 3)
    if (short.length) out.push(<Pairs items={short.map((i) => ({ label: i.label, value: i.value }))} />)
  }
  return out
}

export default function AiPending({ target, onUnauthenticated }: { target: ProjectTarget; onUnauthenticated: () => void }) {
  const [status, setStatus] = useState<'pending' | 'all'>('pending')
  const [page, setPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = usePageSize('aiPending')
  const [timeSort, setTimeSort] = useState<TableSort | null>(null)
  const [data, setData] = useState<ListData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [asking, setAsking] = useState<{ row: PendingRow; approve: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [askError, setAskError] = useState('')
  // 여러 건 한꺼번에 — 고른 대기 요청을 지금의 한 건 승인·거절 요청으로 차례로 처리한다(서버가 한 건씩 선점해 두 번 실행되지 않는다).
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<{ approve: boolean } | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [bulkResult, setBulkResult] = useState<{ approve: boolean; ok: number; failed: { row: PendingRow; error: string }[] } | null>(null)

  // 코드 대신 보일 이름 — 서버·채널 이름과 게임 시간대. 못 받으면 코드 그대로 보인다.
  const serverName = useServerName(target)
  const tz = useGameTimeZone(target)
  const [channels, setChannels] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    let alive = true
    callAdmin<{ rows: { id: string; display_name: string | null; code: string }[] }>(target, 'chat.channels')
      .then((r) => { if (alive) setChannels(new Map(r.rows.map((c) => [c.id, c.display_name || c.code]))) })
      .catch(() => {})
    return () => { alive = false }
  }, [target])
  const names: RequestNames = { server: (c) => serverName(c), channel: (id) => channels.get(id) ?? id, tz }

  const loadReq = useRef(0)
  const load = useCallback(async () => {
    const req = ++loadReq.current
    setLoading(true)
    setFailed(false)
    try {
      const res = await callAdmin<ListData>(target, 'aiPending.list', { pageSize: rowsPerPage, order: timeSort?.dir ?? null, status: status === 'pending' ? 'pending' : null, page })
      if (req === loadReq.current) setData(res)
    } catch (e) {
      if (req !== loadReq.current) return
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '승인 대기를 불러오지 못했습니다.')
      setData(null)
      setFailed(true)
    } finally {
      if (req === loadReq.current) setLoading(false)
    }
  }, [target, status, page, timeSort, rowsPerPage, onUnauthenticated])
  useEffect(() => { void load() }, [load])
  // 다른 페이지·상태로 가면 고른 것을 비운다 — 보이지 않는 줄이 함께 처리되지 않게.
  useEffect(() => { setPicked(new Set()) }, [status, page])

  const decide = async () => {
    if (!asking) return
    setBusy(true)
    setAskError('')
    try {
      await callAdmin(target, asking.approve ? 'aiPending.approve' : 'aiPending.reject', { id: asking.row.id })
      setBulkResult(null)
      setNotice(`${own(ACTION_NAME, asking.row.action) ?? asking.row.action} 요청을 ${asking.approve ? '승인해 실행했습니다' : '거절했습니다'}.`)
      setAsking(null)
      void load()
    } catch (e) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setAskError(e instanceof Error ? e.message : '처리하지 못했습니다.')
      void load()
    } finally {
      setBusy(false)
    }
  }

  const rows = data?.rows ?? []
  const accountNames = useAccountNames(target, collectAccountIds(rows.map((r) => r.params)))
  const pickedRows = rows.filter((r) => r.status === 'pending' && picked.has(String(r.id)))
  // 확인 창의 「무엇이 몇 건」 — 요청 종류별로 센다(Map — 요청 이름을 일반 객체의 키로 쓰지 않는다).
  const pickedSummary = [...pickedRows.reduce((m, r) => {
    const name = own(ACTION_NAME, r.action) ?? r.action
    return m.set(name, (m.get(name) ?? 0) + 1)
  }, new Map<string, number>())]

  const decideMany = async () => {
    if (!bulk || progress) return
    const approve = bulk.approve
    const targets = pickedRows
    let ok = 0
    const failed: { row: PendingRow; error: string }[] = []
    setProgress({ done: 0, total: targets.length })
    for (const [i, r] of targets.entries()) {
      try {
        await callAdmin(target, approve ? 'aiPending.approve' : 'aiPending.reject', { id: r.id })
        ok++
      } catch (e) {
        if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
        failed.push({ row: r, error: e instanceof Error ? e.message : '처리하지 못했습니다.' })
      }
      setProgress({ done: i + 1, total: targets.length })
    }
    setProgress(null)
    setBulk(null)
    setPicked(new Set())
    setNotice('')
    setBulkResult({ approve, ok, failed })
    void load()
  }
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? rowsPerPage)))

  return (
    <AccountNamesProvider names={accountNames}>
    <div className="space-y-4">
      <PageHeader title="AI 승인 대기" description="AI 연결이 올린 요청을 보고 승인하거나 거절합니다." />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {notice && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{notice}</div>}
      {bulkResult && (bulkResult.failed.length === 0 ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">
          {formatCount(bulkResult.ok)}건을 {bulkResult.approve ? '승인해 실행했습니다' : '거절했습니다'}.
        </div>
      ) : (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700 space-y-1">
          <Spaced items={[`${bulkResult.approve ? '승인' : '거절'} 성공 ${formatCount(bulkResult.ok)}건`, `실패 ${formatCount(bulkResult.failed.length)}건`]} />
          <ul className="space-y-0.5 text-red-600">
            {bulkResult.failed.map((f) => (
              <li key={f.row.id} className="space-y-0.5">
                <div><Spaced items={[formatDateTime(f.row.requested_at), own(ACTION_NAME, f.row.action) ?? f.row.action]} /></div>
                <div><Spaced items={requestBrief(f.row, names)} /></div>
                <div className="text-xs">{f.error}</div>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <WhiteCard className="p-4">
        <FilterBar>
          <FilterField label="상태">
            <Segmented value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={[{ v: 'pending', label: '대기' }, { v: 'all', label: '전체' }]} />
          </FilterField>
          <RefreshButton className="ml-auto" onClick={() => void load()} loading={loading} />
        </FilterBar>
      </WhiteCard>

      <TableCard
        wide
        columns={[
          { key: 'at', header: '요청 시각', kind: 'datetime', sortValue: (r) => r.requested_at, cell: (r) => formatDateTime(r.requested_at) },
          { key: 'action', header: '요청', kind: 'name', cardTitle: true, cell: (r) => own(ACTION_NAME, r.action) ?? r.action },
          {
            key: 'detail', header: '내용', kind: 'text',
            cell: (r) => (
              // 표에는 짧은 값만 — 긴 글(본문·언어별 문구·아이템 등)까지 전부는 줄을 펼치거나 승인 창에서 본다.
              <Pairs wrap items={requestItems(r, names).flatMap((i) => (i.wide ? [] : [{ label: i.label, value: i.value }]))} />
            ),
          },
          { key: 'by', header: '운영자', kind: 'name', cell: (r) => <span className="inline-flex items-center gap-1.5"><Tag tone="brand">AI</Tag>{r.requested_by}</span> },
          {
            key: 'status', header: '상태', kind: 'status',
            cell: (r) => (
              <div>
                <StatusText tone={statusOf(r).tone}>{statusOf(r).label}</StatusText>
                {r.decided_by && <div className="text-xs text-neutral-500">{r.decided_by}</div>}
                {r.error && <div className="text-xs text-red-600 whitespace-normal">{r.error}</div>}
              </div>
            ),
          },
          {
            key: 'actions', header: '', kind: 'actions',
            cell: (r) => r.status === 'pending' ? (
              <span className="inline-flex gap-1.5">
                <Button size="sm" variant="primary" onClick={() => { setAskError(''); setAsking({ row: r, approve: true }) }}><Check className="w-3.5 h-3.5" />승인</Button>
                <Button size="sm" variant="dangerOutline" onClick={() => { setAskError(''); setAsking({ row: r, approve: false }) }}><X className="w-3.5 h-3.5" />거절</Button>
              </span>
            ) : null,
          },
        ]}
        rows={rows}
        rowKey={(r) => String(r.id)}
        sort={{ value: timeSort, onChange: (s) => { setTimeSort(s); setPage(1) } }}
        select={{ picked, onChange: setPicked, can: (r) => r.status === 'pending', blockedTitle: '처리된 요청' }}
        actions={
          <>
            {pickedRows.length > 0 && <span className="text-sm text-neutral-500">{formatCount(pickedRows.length)}건</span>}
            <Button variant="primary" size="compact" disabled={pickedRows.length === 0} onClick={() => setBulk({ approve: true })}><Check className="w-4 h-4" />승인</Button>
            <Button variant="dangerOutline" size="compact" disabled={pickedRows.length === 0} onClick={() => setBulk({ approve: false })}><X className="w-4 h-4" />거절</Button>
          </>
        }
        expand={(r) => <InfoList items={requestItems(r, names)} />}
        loading={loading}
        failed={failed}
        emptyText={status === 'pending' ? '승인을 기다리는 요청이 없습니다.' : 'AI 가 올린 요청이 없습니다.'}
        footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} pageSize={rowsPerPage} onPageSizeChange={(s) => { setRowsPerPage(s); setPage(1) }} />}
      />

      {bulk && (
        <ConfirmDialog
          open
          title={`${formatCount(pickedRows.length)}건 ${bulk.approve ? '승인' : '거절'}`}
          description={bulk.approve ? '승인하면 한 건씩 바로 실행되고 되돌릴 수 없습니다. 실패한 건이 있어도 나머지는 계속합니다.' : undefined}
          confirmLabel={progress ? `${formatCount(progress.done)}/${formatCount(progress.total)} 처리 중` : bulk.approve ? '승인' : '거절'}
          danger={!bulk.approve}
          busy={!!progress}
          confirmDisabled={pickedRows.length === 0}
          onConfirm={() => void decideMany()}
          onCancel={() => { if (!progress) setBulk(null) }}
        >
          <div className="space-y-3">
            <InfoList items={pickedSummary.map(([name, n]) => ({ label: name, value: `${formatCount(n)}건` }))} />
            {/* 요청마다 한 줄 — 무엇을 누구에게 하는지 승인 전에 본다. 전부는 표의 줄을 펼쳐서 본다. */}
            <ul className="max-h-64 overflow-y-auto divide-y divide-neutral-100 rounded-md border border-neutral-200 text-sm">
              {pickedRows.map((r) => (
                <li key={r.id} className="px-3 py-2 space-y-0.5">
                  <div><Spaced className="text-xs text-neutral-500" items={[formatDateTime(r.requested_at), own(ACTION_NAME, r.action) ?? r.action]} /></div>
                  <div><Spaced items={requestBrief(r, names)} /></div>
                </li>
              ))}
            </ul>
          </div>
        </ConfirmDialog>
      )}

      {asking && (
        <ConfirmDialog
          open
          title={asking.approve ? `${own(ACTION_NAME, asking.row.action) ?? asking.row.action} 승인` : `${own(ACTION_NAME, asking.row.action) ?? asking.row.action} 거절`}
          description={asking.approve ? '승인하면 바로 실행되고 되돌릴 수 없습니다.' : undefined}
          confirmLabel={asking.approve ? '승인' : '거절'}
          danger={!asking.approve}
          busy={busy}
          error={askError || undefined}
          onConfirm={() => void decide()}
          onCancel={() => setAsking(null)}
        >
          <InfoList items={requestItems(asking.row, names)} />
        </ConfirmDialog>
      )}
    </div>
    </AccountNamesProvider>
  )
}

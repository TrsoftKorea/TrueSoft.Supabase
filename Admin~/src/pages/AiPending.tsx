import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard } from '../components/ui/DataTable'
import { TableFooter } from '../components/ui/TableFooter'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { FilterBar, FilterField, RefreshButton } from '../components/ui/FilterBar'
import { Segmented } from '../components/ui/Segmented'
import { Pairs, type Pair } from '../components/ui/Pairs'
import { StatusText, Tag, type Tone } from '../components/ui/StatusText'
import { Button } from '../components/ui/Button'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { PlayerLink } from '../components/ui/PlayerLink'
import { formatDateTime, formatTotal } from '../components/ui/format'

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

const ACTION_NAME: Record<string, string> = {
  'mails.send': '우편 발송',
  'mails.createSchedule': '우편 예약',
  'userData.update': '플레이어 데이터 수정',
  'coupons.create': '쿠폰 발행',
  'chat.notice': '채팅 공지',
  'remoteConfig.setOperatorValue': '원격 설정 운영 계정 값',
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
    : STATUS[r.status]
const MAIL_TARGET: Record<string, string> = { all: '전체 플레이어', server: '서버', players: '플레이어', operators: '운영 계정' }

const text = (v: unknown) => (v === null || v === undefined ? '없음' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const items = (v: unknown): ReactNode => {
  const list = Array.isArray(v) ? (v as { key?: string; count?: number }[]) : []
  return list.length ? <span className="inline-flex flex-wrap gap-1.5">{list.map((it, i) => <Tag key={i}>{`${it.key ?? '?'} ×${it.count ?? 1}`}</Tag>)}</span> : '없음'
}

/** 요청을 사람이 읽을 꼴로 — 우편이면 대상·제목·아이템, 데이터 수정이면 칸마다 지금 값과 바꿀 값. */
export function requestPairs(r: Pick<PendingRow, 'action' | 'params' | 'snapshot'>): Pair[] {
  const p = r.params
  switch (r.action) {
    case 'mails.send':
    case 'mails.createSchedule': {
      const ids = Array.isArray(p['accountIds']) ? p['accountIds'].length : 0
      const mode = String(p['mode'] ?? '')
      return [
        { label: '대상', value: mode === 'players' ? `플레이어 ${ids}명` : mode === 'server' ? `서버 ${text(p['serverId'])}` : MAIL_TARGET[mode] ?? mode },
        { label: '제목', value: text(p['title']) },
        { label: '아이템', value: items(p['items']) },
        ...(p['push'] ? [{ label: '푸시', value: '보냄' }] : []),
        ...(r.action === 'mails.createSchedule' ? [{ label: '시각', value: text(p['scheduledAt'] ?? p['repeatTime']) }] : []),
      ]
    }
    case 'userData.update': {
      const patch = (p['patch'] ?? {}) as Record<string, unknown>
      const before = r.snapshot?.before ?? {}
      return Object.keys(patch).map((k) => ({ label: k, value: `${text(before[k])} → ${text(patch[k])}` }))
    }
    case 'coupons.create':
      return [
        { label: '종류', value: p['kind'] === 'keyword' ? '공용' : '개별' },
        { label: '제목', value: text(p['title']) },
        { label: p['kind'] === 'keyword' ? '코드' : '수량', value: text(p['kind'] === 'keyword' ? p['code'] : p['quantity']) },
        { label: '아이템', value: items(p['items']) },
      ]
    case 'chat.notice':
      return [{ label: '채널', value: text(p['channelId']) }, { label: '내용', value: text(p['content']) }]
    case 'remoteConfig.setOperatorValue':
      return [{ label: '키', value: text(p['key']) }, { label: '값', value: text(p['valueJson']) }]
    default:
      return Object.entries(p).map(([k, v]) => ({ label: k, value: text(v) }))
  }
}

export default function AiPending({ target, onUnauthenticated }: { target: ProjectTarget; onUnauthenticated: () => void }) {
  const [status, setStatus] = useState<'pending' | 'all'>('pending')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<ListData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [asking, setAsking] = useState<{ row: PendingRow; approve: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [askError, setAskError] = useState('')

  const loadReq = useRef(0)
  const load = useCallback(async () => {
    const req = ++loadReq.current
    setLoading(true)
    setFailed(false)
    try {
      const res = await callAdmin<ListData>(target, 'aiPending.list', { status: status === 'pending' ? 'pending' : null, page })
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
  }, [target, status, page, onUnauthenticated])
  useEffect(() => { void load() }, [load])

  const decide = async () => {
    if (!asking) return
    setBusy(true)
    setAskError('')
    try {
      await callAdmin(target, asking.approve ? 'aiPending.approve' : 'aiPending.reject', { id: asking.row.id })
      setNotice(`${ACTION_NAME[asking.row.action] ?? asking.row.action} 요청을 ${asking.approve ? '승인해 실행했습니다' : '거절했습니다'}.`)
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
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? 30)))

  return (
    <div className="space-y-4">
      <PageHeader title="AI 승인 대기" description="AI 연결이 올린 요청을 보고 승인하거나 거절합니다." />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {notice && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{notice}</div>}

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
          { key: 'at', header: '요청 시각', kind: 'datetime', cell: (r) => formatDateTime(r.requested_at) },
          { key: 'action', header: '요청', kind: 'name', cardTitle: true, cell: (r) => ACTION_NAME[r.action] ?? r.action },
          {
            key: 'detail', header: '내용', kind: 'text',
            cell: (r) => (
              <div className="space-y-1 whitespace-normal">
                {r.action === 'userData.update' && r.snapshot?.accountId && <PlayerLink accountId={r.snapshot.accountId} name={null} />}
                <Pairs items={requestPairs(r)} wrap />
              </div>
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
        loading={loading}
        failed={failed}
        emptyText={status === 'pending' ? '승인을 기다리는 요청이 없습니다.' : 'AI 가 올린 요청이 없습니다.'}
        footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} />}
      />

      {asking && (
        <ConfirmDialog
          open
          title={asking.approve ? `${ACTION_NAME[asking.row.action] ?? asking.row.action} 승인` : `${ACTION_NAME[asking.row.action] ?? asking.row.action} 거절`}
          description={asking.approve ? '승인하면 바로 실행되고 되돌릴 수 없습니다.' : undefined}
          confirmLabel={asking.approve ? '승인' : '거절'}
          danger={!asking.approve}
          busy={busy}
          error={askError || undefined}
          onConfirm={() => void decide()}
          onCancel={() => setAsking(null)}
        >
          <Pairs items={requestPairs(asking.row)} wrap />
        </ConfirmDialog>
      )}
    </div>
  )
}

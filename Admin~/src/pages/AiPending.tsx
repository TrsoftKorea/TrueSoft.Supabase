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
import { InfoList, type InfoItem } from '../components/ui/InfoList'
import { Pairs } from '../components/ui/Pairs'
import { StatusText, Tag, type Tone } from '../components/ui/StatusText'
import { Button } from '../components/ui/Button'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { PlayerLink } from '../components/ui/PlayerLink'
import { formatDateTime, formatTotal } from '../components/ui/format'
import { AI_APPROVAL_LABEL } from '../../supabase/functions/admin-api/ai-actions'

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
 * 한 action 은 한 줄로 쓴다 — 검사가 줄 단위로 읽는다. 여기 없는 인자가 와도 화면은 이름 그대로 보인다.
 */
export const REQUEST_FIELDS: Record<string, Record<string, string>> = {
  'mails.send': { mode: '대상', serverId: '서버', accountIds: '플레이어', title: '제목', content: '본문', localized: '언어별 문구', items: '아이템', category: '분류', expiresAt: '수령 기한', openForNew: '나중에 들어온 플레이어', push: '푸시', pushIsAd: '광고성 푸시', platform: '플랫폼' },
  'mails.createSchedule': { scheduleType: '발송 방식', scheduledAt: '예약 시각', repeatUnit: '반복', repeatDow: '요일', repeatDom: '날짜', repeatTime: '반복 시각', mode: '대상', serverId: '서버', accountIds: '플레이어', title: '제목', content: '본문', localized: '언어별 문구', items: '아이템', category: '분류', expiresDays: '수령 기한', openForNew: '나중에 들어온 플레이어', push: '푸시', pushIsAd: '광고성 푸시', platform: '플랫폼' },
  'coupons.create': { kind: '종류', title: '제목', content: '본문', code: '코드', prefix: '코드 앞부분', randomLen: '코드 길이', quantity: '수량', maxUses: '최대 사용 횟수', items: '아이템', category: '분류', expiresAt: '사용 기한', mailExpiresDays: '우편 수령 기한', isActive: '사용' },
  'chat.notice': { channelId: '채널', serverId: '서버', content: '내용' },
  'remoteConfig.setOperatorValue': { key: '키', valueJson: '값' },
  'game.settingsUpdate': { timeZone: '시간대', defaultLanguage: '기본 언어', withdrawalDelayDays: '탈퇴 유예', guestInactiveDays: '게스트 자동 삭제', webWithdrawal: '웹 계정 삭제', playnanoo: '플레이나누 병행' },
  'push.updateTrigger': { code: '상황', title: '제목', body: '본문', localized: '언어별 문구' },
  'push.updateAd': { titlePrefix: '제목 앞 표시', footer: '수신 거부 안내', localized: '언어별 문구' },
  'supportFaqs.upsert': { id: '질문 번호', categoryId: '분류', question: '질문', answer: '답', localized: '언어별 문구', sortOrder: '순서', isActive: '사용' },
  'supportFaqs.delete': { id: '질문 번호' },
  'supportFaqs.setActive': { id: '질문 번호', isActive: '사용' },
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
    : STATUS[r.status]
const MAIL_TARGET: Record<string, string> = { all: '전체 플레이어', server: '서버', players: '플레이어', operators: '테스트 플레이어' }
const SCHEDULE_TYPE: Record<string, string> = { scheduled: '예약 한 번', repeat: '반복' }
const REPEAT_UNIT: Record<string, string> = { day: '매일', week: '매주', month: '매월' }
const DOW_LABEL = ['일', '월', '화', '수', '목', '금', '토']
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

const text = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v))
const items = (v: unknown): ReactNode => {
  const list = Array.isArray(v) ? (v as { key?: string; count?: number }[]) : []
  return list.length ? <span className="inline-flex flex-wrap gap-1.5">{list.map((it, i) => <Tag key={i}>{`${it.key ?? '?'} ×${it.count ?? 1}`}</Tag>)}</span> : '없음'
}
/** 언어별 문구 {"en": {"title": …, "content": …}} — 언어마다 한 줄, 값은 줄을 나눠 보인다. */
const localizedView = (v: unknown): ReactNode => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return text(v)
  const langs = Object.entries(v as Record<string, unknown>)
  if (!langs.length) return '없음'
  return (
    <span className="block space-y-1">
      {langs.map(([lang, body]) => (
        <span key={lang} className="flex items-start gap-1.5">
          <Tag>{lang}</Tag>
          <span className="whitespace-pre-wrap">
            {body && typeof body === 'object' ? Object.values(body as Record<string, unknown>).map(text).join('\n') : text(body)}
          </span>
        </span>
      ))}
    </span>
  )
}

// 한 줄을 다 쓰는 긴 값 — 좁은 칸에 넣으면 몇 글자마다 꺾인다.
const WIDE_KEYS = new Set(['content', 'answer', 'question', 'body', 'footer', 'localized', 'accountIds', 'items', 'valueJson'])

function fieldValue(key: string, v: unknown): ReactNode {
  if (v === null || v === undefined || v === '') return '없음'
  if (typeof v === 'boolean') return key === 'push' ? (v ? '보냄' : '안 보냄') : v ? '켬' : '끔'
  switch (key) {
    case 'mode': return MAIL_TARGET[String(v)] ?? text(v)
    case 'kind': return v === 'keyword' ? '공용' : v === 'normal' ? '개별' : text(v)
    case 'scheduleType': return SCHEDULE_TYPE[String(v)] ?? text(v)
    case 'repeatUnit': return REPEAT_UNIT[String(v)] ?? text(v)
    case 'repeatDow': return Array.isArray(v) ? v.map((d) => `${DOW_LABEL[Number(d)] ?? d}요일`).join(' ') : `${DOW_LABEL[Number(v)] ?? text(v)}요일`
    case 'repeatDom': return `${text(v)}일`
    case 'items': return items(v)
    case 'localized': return localizedView(v)
    case 'accountIds': {
      const ids = Array.isArray(v) ? v.map(String) : []
      return <span className="inline-flex flex-wrap gap-1.5"><span>{`${ids.length}명`}</span>{ids.map((id) => <Tag key={id}>{id}</Tag>)}</span>
    }
    case 'expiresDays': case 'mailExpiresDays': case 'withdrawalDelayDays': return `${text(v)}일`
    case 'guestInactiveDays': return Number(v) === 0 ? '끔' : `${text(v)}일`
    case 'content': case 'answer': case 'body': case 'footer': return <span className="whitespace-pre-wrap">{text(v)}</span>
  }
  if (typeof v === 'string' && ISO_TIME.test(v)) return formatDateTime(v)
  return text(v)
}

/**
 * 요청을 사람이 읽을 꼴로 — 실행될 인자 전부(REQUEST_FIELDS 순서, 그 밖의 인자는 이름 그대로 뒤에).
 * 플레이어 데이터 수정은 바꿀 칸마다 지금 값과 새 값.
 */
export function requestItems(r: Pick<PendingRow, 'action' | 'params' | 'snapshot'>): InfoItem[] {
  const p = r.params ?? {}
  const fields = REQUEST_FIELDS[r.action] ?? {}
  const keys = [...Object.keys(fields).filter((k) => k in p), ...Object.keys(p).filter((k) => !(k in fields))]
  return keys.flatMap((k): InfoItem[] => {
    if (r.action === 'userData.update' && k === 'patch') {
      const patch = (p['patch'] ?? {}) as Record<string, unknown>
      const before = r.snapshot?.before ?? {}
      return Object.keys(patch).map((f) => ({ label: f, value: `${text(before[f] ?? null)} → ${text(patch[f] ?? null)}` }))
    }
    if (r.action === 'userData.update' && k === 'accountId' && typeof p[k] === 'string') {
      return [{ label: fields[k], value: <PlayerLink accountId={p[k] as string} name={null} /> }]
    }
    return [{ label: fields[k] ?? k, value: fieldValue(k, p[k]), wide: WIDE_KEYS.has(k) }]
  })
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
              // 표에는 짧은 값만 — 긴 글(본문·언어별 문구·아이템 등)까지 전부는 줄을 펼치거나 승인 창에서 본다.
              <Pairs wrap items={requestItems(r).flatMap((i) => (i.wide ? [] : [{ label: i.label, value: i.value }]))} />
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
        expand={(r) => <InfoList items={requestItems(r)} />}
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
          <InfoList items={requestItems(asking.row)} />
        </ConfirmDialog>
      )}
    </div>
  )
}

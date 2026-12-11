import { useEffect, useRef, useState, useCallback } from 'react'
import { callAdmin, NotAuthenticatedError } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { TableFooter, usePageSize } from '../../components/ui/TableFooter'
import { TableCard, type Column, type TableSort } from '../../components/ui/DataTable'
import { StatusText, Tags, type Tone } from '../../components/ui/StatusText'
import { ErrorBanner } from '../../components/ui/ErrorBanner'
import { formatDateTime, formatTotal, itemLabels } from '../../components/ui/format'
import { MailContent, type MailLocalized } from '../../components/MailContent'
import { useDefaultLanguage } from '../../lib/languages'

type GameItem = { key: string; display_name: string }

type MailRow = {
  id: string
  category: string
  title: string
  content: string | null
  localized?: MailLocalized
  items: { key: string; count: number }[] | null
  items_claimed_at: string | null
  deleted_at: string | null
  expires_at: string
  created_at: string
}
type MailData = { rows: MailRow[]; total: number; pageSize: number }

// 우편 내역 화면의 상태 구분에 "기한 만료"를 더한다 — 문의 대응에서는 "왜 못 받았나"가 가장 먼저 나온다.
function statusOf(r: MailRow): { label: string; tone: Tone } {
  if (r.deleted_at) return { label: '삭제', tone: 'muted' }
  if (r.items_claimed_at) return { label: '수령', tone: 'ok' }
  if (new Date(r.expires_at).getTime() <= Date.now()) return { label: '기한 만료', tone: 'warn' }
  return { label: '미수령', tone: 'plain' }
}

export default function MailsTab({
  target,
  onUnauthenticated,
  accountId,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
  accountId: string
}) {
  const [page, setPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = usePageSize('player.mails')
  const [timeSort, setTimeSort] = useState<TableSort | null>(null)
  const [data, setData] = useState<MailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const [catalog, setCatalog] = useState<GameItem[]>([])
  const defaultLang = useDefaultLanguage(target)

  const report = useCallback((e: unknown, fallback: string) => {
    if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
    setError(e instanceof Error ? e.message : fallback)
  }, [onUnauthenticated])

  // 쪽을 빠르게 넘기면 늦게 온 옛 응답이 새 쪽을 덮는다 — 마지막 요청만 반영한다.
  const loadReq = useRef(0)
  const load = useCallback(async () => {
    const req = ++loadReq.current
    setLoading(true)
    setFailed(false)
    try {
      // 검색어 칸이 계정 ID 도 찾는다. 전체 ID 를 넣으므로 이 사람 것만 걸린다.
      const res = await callAdmin<MailData>(target, 'mails.getRecords', { pageSize: rowsPerPage, order: timeSort?.dir ?? null, sortKey: timeSort?.key === 'expires' ? 'expires' : null, search: accountId, page })
      if (req === loadReq.current) setData(res)
    } catch (e: unknown) {
      if (req !== loadReq.current) return
      report(e, '받은 우편을 불러오지 못했습니다.')
      setData(null)
      setFailed(true)
    } finally {
      if (req === loadReq.current) setLoading(false)
    }
  }, [target, accountId, page, timeSort, rowsPerPage, report])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    callAdmin<GameItem[]>(target, 'gameItems.list')
      .then(setCatalog)
      .catch((e: unknown) => report(e, '아이템 목록을 불러오지 못했습니다.'))
  }, [target, report])

  const columns: Column<MailRow>[] = [
    { key: 'at', header: '받은 시각', kind: 'datetime', sortValue: (r) => r.created_at, cell: (r) => formatDateTime(r.created_at) },
    // 본문·언어별 글은 줄을 펼쳐서 본다. 보상은 짧아 내용 폭만 쓴다.
    { key: 'title', header: '제목', kind: 'text', cardTitle: true, cell: (r) => r.title || null },
    { key: 'items', header: '보상', kind: 'name', cell: (r) => (r.items?.length ? <Tags items={itemLabels(r.items, catalog)} /> : null) },
    { key: 'status', header: '상태', kind: 'status', cell: (r) => { const st = statusOf(r); return <StatusText tone={st.tone}>{st.label}</StatusText> } },
    { key: 'expires', header: '수령 기한', kind: 'datetime', sortValue: (r) => r.expires_at, cell: (r) => formatDateTime(r.expires_at) },
  ]

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? rowsPerPage)))

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <TableCard
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        sort={{ value: timeSort, onChange: (s) => { setTimeSort(s); setPage(1) } }}
        loading={loading}
        failed={failed}
        emptyText="받은 우편이 없습니다."
        expand={(r) => <MailContent title={r.title} content={r.content} localized={r.localized} items={r.items} catalog={catalog} defaultLang={defaultLang} />}
        footer={<TableFooter summary={<><span className="block">{formatTotal(total)}</span><span className="block">보관 기간이 지난 우편은 빠집니다</span></>} page={page} totalPages={totalPages} onPageChange={setPage} pageSize={rowsPerPage} onPageSizeChange={(s) => { setRowsPerPage(s); setPage(1) }} />}
      />
    </div>
  )
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Check, MessageSquare, Pencil } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { areaCls, inputCls } from '../components/ui/Input'
import { DEFAULT_REASON_LABELS, REASON_LABELS_FAILED, UnnamedReason, useReasonLabels, type ReasonRow } from '../lib/reportReasons'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard, type Column, type TableSort } from '../components/ui/DataTable'
import { TableFooter, usePageSize } from '../components/ui/TableFooter'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { EditDialog } from '../components/ui/EditDialog'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { InfoList } from '../components/ui/InfoList'
import { Pairs } from '../components/ui/Pairs'
import { Segmented } from '../components/ui/Segmented'
import { StatusText, Tag, Tags, type Tone } from '../components/ui/StatusText'
import { Button } from '../components/ui/Button'
import { Tabs } from '../components/ui/Tabs'
import { FilterBar, FilterField, RefreshButton } from '../components/ui/FilterBar'
import { formatCount, formatDateTime, formatTotal } from '../components/ui/format'
import { AccountIdCell, PlayerFilterChip, PlayerLink, playerLabel, useFilterPlayer, useOnChange, withPlayer } from '../components/ui/PlayerLink'
import { own } from '../lib/own'

type Status = 'open' | 'resolved' | 'dismissed'
type ReportRow = {
  id: string; created_at: string; status: Status; reasons: string[]; memo: string | null
  chat_message_id: number | null; chat_content: string | null
  target_account_id: string; target_user_id: string; target_display_name: string
  reporter_account_id: string; reporter_user_id: string; reporter_display_name: string
  handled_at: string | null; handled_by: string | null; handled_note: string | null
}
type ReportData = { rows: ReportRow[]; total: number; pageSize: number }
type TargetRow = {
  target_account_id: string; target_user_id: string; target_display_name: string
  total: number; open: number; reporters: number; last_at: string; by_reason: Record<string, number> | null
}

type Tab = 'players' | 'list' | 'reasons'
type StatusFilter = Status | 'all'
type Days = '7' | '30' | '90'

const STATUS: Record<Status, { label: string; tone: Tone }> = {
  open: { label: '처리 대기', tone: 'warn' },
  resolved: { label: '처리 완료', tone: 'ok' },
  dismissed: { label: '기각', tone: 'muted' },
}
const STATUS_FILTERS: { v: StatusFilter; label: string }[] = [
  { v: 'open', label: '처리 대기' }, { v: 'resolved', label: '처리 완료' }, { v: 'dismissed', label: '기각' }, { v: 'all', label: '전체' },
]
const DAYS: { v: Days; label: string }[] = [{ v: '7', label: '7일' }, { v: '30', label: '30일' }, { v: '90', label: '90일' }]
const NOTE_MAX = 500

/** 그 플레이어의 신고 목록(처리 상태 전부). reporter 면 그 플레이어가 보낸 신고. */
export const reportsPath = (accountId: string, name?: string | null, reporter = false) =>
  `${withPlayer('/reports', accountId, name)}&tab=list&status=all${reporter ? '&role=reporter' : ''}`

const toStatusFilter =(v: string | null): StatusFilter => (STATUS_FILTERS.find((s) => s.v === v)?.v ?? 'open')

/** 사유별 횟수 — 많은 사유가 앞에 온다. */
export const reasonPairs = (by: Record<string, number> | null, labelOf: (code: string) => ReactNode) =>
  Object.entries(by ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code, n]) => ({ label: labelOf(code), value: formatCount(n) }))

const LABEL_MAX = 40

/** 사유 코드에 이름 붙이기 — 비우고 저장하면 붙인 이름이 지워져 기본 이름(없으면 「이름 없음」)이 보인다. */
function ReasonDialog({ target, onUnauthenticated, row, onClose, onDone }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  row: ReasonRow
  onClose: () => void
  onDone: () => void
}) {
  const [label, setLabel] = useState(row.label ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const tooLong = label.trim().length > LABEL_MAX

  const submit = async () => {
    if (busy || tooLong) return
    setBusy(true)
    setError('')
    try {
      await callAdmin(target, 'reports.setReasonLabel', { code: row.code, label: label.trim() })
      onDone()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <EditDialog
      title="사유 이름"
      description={row.code}
      busy={busy}
      error={error || undefined}
      onClose={onClose}
      footer={<>
        <Button variant="outline" onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={() => void submit()} disabled={busy || tooLong}>
          <Check className="w-4 h-4" />{busy ? '저장 중…' : '저장'}
        </Button>
      </>}
    >
      <FilterField label="이름">
        <input value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submit() }} autoFocus className={inputCls + ' w-full'} />
        <p className={`mt-1 text-xs ${tooLong ? 'text-red-600' : 'text-neutral-500'}`}>{formatCount(LABEL_MAX)}자까지 넣습니다. 비우면 코드가 보입니다.</p>
      </FilterField>
    </EditDialog>
  )
}

/** 신고 처리 — 고른 신고 여럿 또는 한 건을 처리 완료·기각으로 적는다. 메모는 선택. */
function HandleDialog({ target, onUnauthenticated, rows, onClose, onDone }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  rows: ReportRow[]
  onClose: () => void
  onDone: (updated: number) => void
}) {
  const [status, setStatus] = useState<'resolved' | 'dismissed'>('resolved')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const tooLong = note.trim().length > NOTE_MAX
  const one = rows.length === 1 ? rows[0]! : null

  const submit = async () => {
    if (busy || tooLong) return
    setBusy(true)
    setError('')
    try {
      const res = await callAdmin<{ updated: number }>(target, 'reports.setStatus', { ids: rows.map((r) => r.id), status, note: note.trim() })
      onDone(res.updated)
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '처리하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <EditDialog
      title="신고 처리"
      description={one ? playerLabel(one.target_display_name, one.target_account_id, one.target_user_id) : `${formatCount(rows.length)}건`}
      busy={busy}
      error={error || undefined}
      onClose={onClose}
      footer={<>
        <Button variant="outline" onClick={onClose} disabled={busy}>취소</Button>
        <Button variant="primary" onClick={() => void submit()} disabled={busy || tooLong}>
          <Check className="w-4 h-4" />{busy ? '저장 중…' : '저장'}
        </Button>
      </>}
    >
      <div className="space-y-4">
        <FilterField label="결과">
          <Segmented value={status} onChange={setStatus} options={[{ v: 'resolved', label: '처리 완료' }, { v: 'dismissed', label: '기각' }]} />
        </FilterField>
        <FilterField label="메모">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={areaCls + ' w-full'} />
          <p className={`mt-1 text-xs ${tooLong ? 'text-red-600' : 'text-neutral-500'}`}>운영자만 봅니다. {formatCount(NOTE_MAX)}자까지 넣습니다.</p>
        </FilterField>
      </div>
    </EditDialog>
  )
}

/**
 * 플레이어 신고. 플레이어별 모음은 신고받은 사람마다 사유별 횟수를 모아 제재할지 가늠하고, 신고 목록은 한 건씩 처리한다.
 * 신고는 처리 상태만 바꿀 뿐 지우지 않는다 — 제재 근거라 탈퇴해도 남는다.
 */
export default function Reports({ target, onUnauthenticated }: { target: ProjectTarget; onUnauthenticated: () => void }) {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const tabParam = params.get('tab')
  const tab: Tab = tabParam === 'list' || tabParam === 'reasons' ? tabParam : 'players'
  const reasons = useReasonLabels(target)
  const [naming, setNaming] = useState<ReasonRow | null>(null)
  const statusFilter = toStatusFilter(params.get('status'))
  const asReporter = params.get('role') === 'reporter'
  const filter = useFilterPlayer()
  const setParam = (k: string, v: string | null) => setParams((p) => { if (v === null) p.delete(k); else p.set(k, v); return p })

  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const report = useCallback((e: unknown, fallback: string) => {
    if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
    setError(e instanceof Error ? e.message : fallback)
  }, [onUnauthenticated])

  // ── 플레이어별 모음
  const [days, setDays] = useState<Days>('30')
  const [targets, setTargets] = useState<TargetRow[] | null>(null)
  const [targetsLoading, setTargetsLoading] = useState(false)
  const [targetsFailed, setTargetsFailed] = useState(false)
  const targetsReq = useRef(0)
  const loadTargets = useCallback(async () => {
    const n = ++targetsReq.current
    setTargetsLoading(true)
    try {
      const res = await callAdmin<{ rows: TargetRow[] }>(target, 'reports.getTargets', { days: Number(days) })
      if (n !== targetsReq.current) return
      setTargets(res.rows)
      setTargetsFailed(false)
    } catch (e: unknown) {
      if (n !== targetsReq.current) return
      report(e, '신고 모음을 불러오지 못했습니다.')
      setTargets(null)
      setTargetsFailed(true)
    } finally {
      if (n === targetsReq.current) setTargetsLoading(false)
    }
  }, [target, days, report])
  useEffect(() => { if (tab === 'players') void loadTargets() }, [tab, loadTargets])

  // ── 신고 목록
  const [page, setPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = usePageSize('reports')
  const [timeSort, setTimeSort] = useState<TableSort | null>(null)
  useOnChange(`${filter.accountId}|${statusFilter}|${asReporter}`, () => setPage(1))
  const [data, setData] = useState<ReportData | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [handling, setHandling] = useState<ReportRow[] | null>(null)
  const [reopen, setReopen] = useState<ReportRow | null>(null)
  const [reopening, setReopening] = useState(false)
  const [reopenError, setReopenError] = useState('')

  // 조건을 빠르게 바꾸면 늦게 온 옛 응답이 새 목록을 덮는다 — 마지막 요청만 반영한다.
  const req = useRef(0)
  const loadList = useCallback(async () => {
    const n = ++req.current
    setLoading(true)
    try {
      const res = await callAdmin<ReportData>(target, 'reports.list', { pageSize: rowsPerPage, order: timeSort?.dir ?? null,
        status: statusFilter, accountId: filter.accountId || null, role: asReporter ? 'reporter' : 'target', page,
      })
      if (n !== req.current) return
      setData(res)
      setFailed(false)
      setPicked(new Set())
    } catch (e: unknown) {
      if (n !== req.current) return
      report(e, '신고 목록을 불러오지 못했습니다.')
      setData(null)
      setFailed(true)
    } finally {
      if (n === req.current) setLoading(false)
    }
  }, [target, statusFilter, filter.accountId, asReporter, page, timeSort, rowsPerPage, report])
  useEffect(() => { if (tab === 'list') void loadList() }, [tab, loadList])

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? rowsPerPage)))
  const pickedRows = rows.filter((r) => picked.has(r.id))

  const openList = (accountId: string, name: string) => navigate(reportsPath(accountId, name))

  const confirmReopen = async () => {
    if (!reopen) return
    setReopening(true)
    setReopenError('')
    try {
      await callAdmin(target, 'reports.setStatus', { ids: [reopen.id], status: 'open' })
      setReopen(null)
      void loadList()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setReopenError(e instanceof Error ? e.message : '되돌리지 못했습니다.')
    } finally {
      setReopening(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="신고" description="플레이어가 보낸 신고를 모아 보고 처리합니다." />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {notice && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{notice}</div>}

      <Tabs value={tab} onChange={(t) => { setNotice(''); setParam('tab', t) }} tabs={[['players', '플레이어별'], ['list', '신고 목록'], ['reasons', '사유']]} />
      {reasons.failed && tab !== 'reasons' && <p className="text-xs text-amber-600">{REASON_LABELS_FAILED}</p>}

      {tab === 'players' && (
        <>
          <WhiteCard className="p-4">
            <FilterBar>
              <FilterField label="기간">
                <Segmented value={days} onChange={setDays} options={DAYS} />
              </FilterField>
              <RefreshButton className="ml-auto" onClick={() => void loadTargets()} loading={targetsLoading} />
            </FilterBar>
          </WhiteCard>
          <TableCard
            columns={[
              { key: 'last', header: '마지막 신고 시각', kind: 'datetime', cell: (t) => formatDateTime(t.last_at) },
              { key: 'player', header: '플레이어', kind: 'name', cell: (t) => <PlayerLink accountId={t.target_account_id} name={t.target_display_name} userId={t.target_user_id} /> },
              { key: 'account', header: '계정 ID', kind: 'mono', cell: (t) => <AccountIdCell accountId={t.target_account_id} /> },
              { key: 'open', header: '처리 대기', kind: 'number', cell: (t) => (t.open ? <StatusText tone="warn">{formatCount(t.open)}</StatusText> : '0') },
              { key: 'total', header: '신고', kind: 'number', cell: (t) => formatCount(t.total) },
              { key: 'reporters', header: '신고한 사람', kind: 'number', cell: (t) => formatCount(t.reporters) },
              { key: 'reasons', header: '사유', kind: 'text', cell: (t) => <Pairs items={reasonPairs(t.by_reason, reasons.labelOf)} /> },
              {
                key: 'actions', header: '', kind: 'actions', cell: (t) => (
                  <Button size="sm" onClick={() => openList(t.target_account_id, t.target_display_name)}>신고 보기</Button>
                ),
              },
            ] satisfies Column<TargetRow>[]}
            rows={targets ?? []}
            rowKey={(t) => t.target_account_id}
            loading={targetsLoading}
            failed={targetsFailed}
            emptyText="기간 안에 신고받은 플레이어가 없습니다."
          />
        </>
      )}

      {tab === 'list' && (
        <>
          <WhiteCard className="p-4">
            <FilterBar>
              <FilterField label="상태">
                <Segmented value={statusFilter} onChange={(v) => setParam('status', v)} options={STATUS_FILTERS} />
              </FilterField>
              {filter.accountId && (
                <FilterField label={asReporter ? '신고자' : '신고 대상'}>
                  <PlayerFilterChip accountId={filter.accountId} name={filter.name} onClear={() => { setParam('role', null); filter.clear() }} />
                </FilterField>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <span className="text-sm text-neutral-500 tabular-nums whitespace-nowrap">{formatCount(picked.size)}건</span>
                <Button variant="primary" size="compact" disabled={picked.size === 0} onClick={() => { setNotice(''); setHandling(pickedRows) }}>
                  <Check className="w-4 h-4" />신고 처리
                </Button>
                <RefreshButton onClick={() => void loadList()} loading={loading} />
              </div>
            </FilterBar>
          </WhiteCard>
          <TableCard
            columns={[
              { key: 'time', header: '신고 시각', kind: 'datetime', sortValue: (r) => r.created_at, cell: (r) => formatDateTime(r.created_at) },
              { key: 'target', header: '신고 대상', kind: 'name', cell: (r) => <PlayerLink accountId={r.target_account_id} name={r.target_display_name} userId={r.target_user_id} /> },
              { key: 'reporter', header: '신고자', kind: 'name', cell: (r) => <PlayerLink accountId={r.reporter_account_id} name={r.reporter_display_name} userId={r.reporter_user_id} /> },
              { key: 'reasons', header: '사유', kind: 'name', cell: (r) => <Tags items={r.reasons.map(reasons.labelOf)} /> },
              {
                key: 'content', header: '내용', kind: 'text',
                full: (r) => [r.chat_content, r.memo].filter(Boolean).join('\n'),
                cell: (r) => r.chat_content
                  ? <span className="inline-flex items-center gap-1.5"><Tag title="채팅 메시지 신고"><MessageSquare className="w-3 h-3" /></Tag>{r.chat_content}</span>
                  : r.memo,
              },
              { key: 'status', header: '상태', kind: 'status', cell: (r) => <StatusText tone={own(STATUS, r.status)?.tone ?? 'plain'}>{own(STATUS, r.status)?.label ?? '알 수 없음'}</StatusText> },
              {
                key: 'actions', header: '', kind: 'actions', cell: (r) => r.status === 'open'
                  ? <Button size="sm" className="w-16" onClick={() => { setNotice(''); setHandling([r]) }}>처리</Button>
                  : <Button size="sm" className="w-16" onClick={() => { setReopenError(''); setReopen(r) }}>되돌리기</Button>,
              },
            ] satisfies Column<ReportRow>[]}
            rows={rows}
            rowKey={(r) => r.id}
            sort={{ value: timeSort, onChange: (s) => { setTimeSort(s); setPage(1) } }}
            select={{ picked, onChange: setPicked, can: (r) => r.status === 'open', blockedTitle: '처리된 신고는 되돌린 뒤 다시 처리합니다.' }}
            expand={(r) => (
              <InfoList items={[
                { label: '채팅 메시지', value: r.chat_content, wide: true },
                { label: '메모', value: r.memo && <span className="whitespace-pre-wrap">{r.memo}</span>, wide: true },
                ...(r.status === 'open' ? [] : [
                  { label: '처리 시각', value: r.handled_at && formatDateTime(r.handled_at) },
                  { label: '처리한 운영자', value: r.handled_by },
                  { label: '처리 메모', value: r.handled_note && <span className="whitespace-pre-wrap">{r.handled_note}</span>, wide: true },
                ]),
              ]} />
            )}
            loading={loading}
            failed={failed}
            emptyText="신고가 없습니다."
            footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} pageSize={rowsPerPage} onPageSizeChange={(s) => { setRowsPerPage(s); setPage(1) }} />}
          />
        </>
      )}

      {tab === 'reasons' && (
        <TableCard
          actions={<RefreshButton onClick={() => void reasons.reload()} loading={reasons.loading} />}
          columns={[
            { key: 'code', header: '코드', kind: 'mono', cell: (r) => r.code },
            { key: 'label', header: '이름', kind: 'name', cell: (r) => r.label ?? (own(DEFAULT_REASON_LABELS, r.code) ? <span className="inline-flex items-center gap-1.5"><Tag>기본</Tag>{own(DEFAULT_REASON_LABELS, r.code)}</span> : <UnnamedReason code={r.code} />) },
            { key: 'count', header: '받은 신고', kind: 'number', cell: (r) => formatCount(r.count) },
            {
              key: 'actions', header: '', kind: 'actions', cell: (r) => (
                <Button variant="edit" size="sm" onClick={() => setNaming(r)}><Pencil className="w-3.5 h-3.5" />이름 수정</Button>
              ),
            },
          ] satisfies Column<ReasonRow>[]}
          rows={reasons.rows ?? []}
          rowKey={(r) => r.code}
          loading={reasons.loading && !reasons.rows}
          failed={reasons.failed}
          emptyText="받은 신고 사유가 없습니다."
        />
      )}

      {naming && (
        <ReasonDialog
          target={target}
          onUnauthenticated={onUnauthenticated}
          row={naming}
          onClose={() => setNaming(null)}
          onDone={() => { setNaming(null); void reasons.reload() }}
        />
      )}

      {handling && (
        <HandleDialog
          target={target}
          onUnauthenticated={onUnauthenticated}
          rows={handling}
          onClose={() => setHandling(null)}
          onDone={(updated) => {
            setHandling(null)
            setNotice(`신고 ${formatCount(updated)}건을 처리했습니다.`)
            void loadList()
          }}
        />
      )}

      <ConfirmDialog
        open={!!reopen}
        title="처리 되돌리기"
        confirmLabel="되돌리기"
        busy={reopening}
        error={reopenError || undefined}
        onConfirm={() => void confirmReopen()}
        onCancel={() => setReopen(null)}
        description="처리 대기로 돌아가고 처리 메모는 지워집니다."
      >
        {reopen && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">
            <div className="text-neutral-800">{playerLabel(reopen.target_display_name, reopen.target_account_id, reopen.target_user_id)}</div>
            <div className="text-xs text-neutral-500 mt-1">{own(STATUS, reopen.status)?.label ?? '알 수 없음'} {reopen.handled_at && formatDateTime(reopen.handled_at)}</div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  )
}

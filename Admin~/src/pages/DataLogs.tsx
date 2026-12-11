import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { MultiSelect } from '../components/ui/Select'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { inputCls } from '../components/ui/Input'
import { TableFooter, usePageSize } from '../components/ui/TableFooter'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard, type TableSort } from '../components/ui/DataTable'
import { DateRangePicker } from '../components/ui/DateRangePicker'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { formatDateTime, diffPairs, diffSummary, formatTotal } from '../components/ui/format'
import { Pairs } from '../components/ui/Pairs'
import { Tag } from '../components/ui/StatusText'
import { Button } from '../components/ui/Button'
import { FilterBar, FilterField, RefreshButton, SearchActions } from '../components/ui/FilterBar'
import { AccountIdCell, PlayerFilterChip, PlayerLink, playerLabel, useFilterPlayer, useOnChange } from '../components/ui/PlayerLink'
import { RestoreSaveModal } from './players/RestoreSaveModal'

type LogRow = { id: number; account_id: string; display_name: string | null; diff: Record<string, unknown>; source: string | null; created_at: string }
type LogData = { rows: LogRow[]; total: number; pageSize: number; nameSearchTruncated?: boolean }
// 바뀐 필드는 한 번에 이만큼까지 — 서버(admin-api dataLogs.list 의 DATA_LOG_FIELDS_MAX)도 같은 수에서 거절한다.
const FIELDS_MAX = 20

export default function DataLogs({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const filter = useFilterPlayer()
  const [playerInput, setPlayerInput] = useState('')
  const [player, setPlayer] = useState('')
  // 바뀐 필드로 거르기 — 고른 필드 중 하나라도 바뀐 기록만 보인다. 고르거나 빼면 바로 다시 찾는다.
  const [columns, setColumns] = useState<string[]>([])
  const [fields, setFields] = useState<string[]>([])
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const [rowsPerPage, setRowsPerPage] = usePageSize('dataLogs')
  const [timeSort, setTimeSort] = useState<TableSort | null>(null)
  useOnChange(filter.accountId, () => setPage(1))
  const [data, setData] = useState<LogData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const [restoreRow, setRestoreRow] = useState<LogRow | null>(null)
  const [notice, setNotice] = useState('')

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  // 조건을 빠르게 바꾸면 늦게 온 옛 응답이 새 목록을 덮는다 — 마지막 요청만 반영한다.
  const loadReq = useRef(0)
  const load = useCallback(async () => {
    const req = ++loadReq.current
    setLoading(true)
    setFailed(false)
    try {
      const res = await callAdmin<LogData>(target, 'dataLogs.list', { pageSize: rowsPerPage, order: timeSort?.dir ?? null,
        accountId: filter.accountId || null, search: filter.accountId ? '' : player, fields, startDate: dateFrom || null, endDate: dateTo || null, page,
      })
      if (req === loadReq.current) setData(res)
    } catch (e: unknown) {
      if (req !== loadReq.current) return
      report(e, '데이터 로그를 불러오지 못했습니다.')
      setData(null)
      setFailed(true)
    } finally {
      if (req === loadReq.current) setLoading(false)
    }
  }, [target, filter.accountId, player, fields, dateFrom, dateTo, page, timeSort, rowsPerPage, report])

  useEffect(() => { void load() }, [load])

  // 필드 목록은 고르기 칸의 후보다 — 못 받으면 칸 아래에 알리고 다시 시도하게 한다(빈 후보를 「맞는 필드 없음」으로 읽지 않게).
  const [columnsFailed, setColumnsFailed] = useState(false)
  const [columnsTry, setColumnsTry] = useState(0)
  useEffect(() => {
    let alive = true
    setColumnsFailed(false)
    callAdmin<{ column_name: string }[]>(target, 'userData.columns')
      .then((cols) => { if (alive) setColumns(cols.map((c) => c.column_name)) })
      .catch((e: unknown) => {
        if (!alive) return
        if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
        setColumns([])
        setColumnsFailed(true)
      })
    return () => { alive = false }
  }, [target, columnsTry, onUnauthenticated])

  const fieldOptions = useMemo(() => columns.map((c) => ({ value: c, label: c })), [columns])

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const pageSize = data?.pageSize ?? rowsPerPage
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const submitSearch = () => { setPlayer(playerInput.trim()); setPage(1) }
  const resetSearch = () => {
    setPlayerInput(''); setPlayer(''); setFields([]); setDateFrom(''); setDateTo(''); setPage(1)
    filter.clear()
  }
  const picked = new Set(fields)
  // 고른 필드를 앞에 두고 표시를 붙인다 — 긴 글 칸은 뒤가 "…"로 잘려 뒤에 있으면 안 보인다.
  const diffItems = (diff: Record<string, unknown>) =>
    diffPairs(diff)
      .sort((a, b) => Number(picked.has(b.label)) - Number(picked.has(a.label)))
      .map((p) => (picked.has(p.label) ? { ...p, label: <Tag tone="brand">{p.label}</Tag> } : p))
  const clearPlayer = () => { filter.clear(); setPage(1) }

  return (
    <div className="space-y-4">
      <PageHeader title="데이터 로그" description="플레이어 데이터가 바뀐 기록을 봅니다." />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {notice && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{notice}</div>}

      {restoreRow && (
        <RestoreSaveModal
          target={target}
          onUnauthenticated={onUnauthenticated}
          accountId={restoreRow.account_id}
          logId={restoreRow.id}
          loggedAt={restoreRow.created_at}
          playerName={playerLabel(restoreRow.display_name, restoreRow.account_id)}
          onClose={() => setRestoreRow(null)}
          onRestored={() => {
            setNotice(`${playerLabel(restoreRow.display_name, restoreRow.account_id)}의 데이터를 ${formatDateTime(restoreRow.created_at)} 변경 전으로 되돌렸습니다.`)
            setRestoreRow(null)
            void load()
          }}
        />
      )}

      <WhiteCard className="p-4">
        <FilterBar>
          <FilterField label="기간">
            <DateRangePicker start={dateFrom || null} end={dateTo || null} onApply={(s, e) => { setDateFrom(s ?? ''); setDateTo(e ?? ''); setPage(1) }} />
          </FilterField>
          {filter.accountId ? (
            <FilterField label="플레이어">
              <PlayerFilterChip accountId={filter.accountId} name={filter.name} onClear={clearPlayer} />
            </FilterField>
          ) : (
            <FilterField label="플레이어" className="flex-1 min-w-[200px]">
              <input
                value={playerInput}
                onChange={(e) => setPlayerInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submitSearch()}
                placeholder="닉네임 / 계정 ID"
                className={inputCls + ' w-full'}
              />
            </FilterField>
          )}
          <FilterField label="바뀐 필드" className="w-full sm:w-72">
            <MultiSelect
              values={fields}
              onChange={(v) => { setFields(v); setPage(1) }}
              options={fieldOptions}
              max={FIELDS_MAX}
              empty={columnsFailed ? '필드 목록을 불러오지 못했습니다' : '맞는 필드 없음'}
              aria-label="바뀐 필드"
            />
            {columnsFailed ? (
              <p className="mt-1 text-xs text-red-600">
                필드 목록을 불러오지 못했습니다.{' '}
                <Button variant="link" size="sm" onClick={() => setColumnsTry((n) => n + 1)}>다시 시도</Button>
              </p>
            ) : fields.length >= FIELDS_MAX && (
              <p className="mt-1 text-xs text-neutral-500">{`${FIELDS_MAX}개까지 고릅니다.`}</p>
            )}
          </FilterField>
          <SearchActions onSearch={submitSearch} onReset={resetSearch} loading={loading} />
          <RefreshButton className="ml-auto" onClick={() => void load()} loading={loading} />
        </FilterBar>
        {data?.nameSearchTruncated && (
          <p className="mt-2 text-xs text-neutral-500">닉네임이 맞는 플레이어가 많아 앞 100명의 기록만 찾았습니다.</p>
        )}
      </WhiteCard>

      <TableCard
        wide
        columns={[
          { key: 'at', header: '시각', kind: 'datetime', sortValue: (r) => r.created_at, cell: (r) => formatDateTime(r.created_at) },
          { key: 'player', header: '플레이어', kind: 'name', cell: (r) => <PlayerLink accountId={r.account_id} name={r.display_name} /> },
          { key: 'account', header: '계정 ID', kind: 'name', cell: (r) => <AccountIdCell accountId={r.account_id} /> },
          { key: 'source', header: '출처', kind: 'name', cell: (r) => r.source },
          { key: 'diff', header: '바뀌기 전 값', kind: 'text', full: (r) => diffSummary(r.diff), cell: (r) => { const p = diffItems(r.diff); return p.length ? <Pairs items={p} /> : null } },
          { key: 'actions', header: '', kind: 'actions', cell: (r) => <Button variant="outline" size="sm" onClick={() => setRestoreRow(r)}>되돌리기</Button> },
        ]}
        rows={rows}
        rowKey={(r) => String(r.id)}
        sort={{ value: timeSort, onChange: (s) => { setTimeSort(s); setPage(1) } }}
        loading={loading}
        failed={failed}
        emptyText="데이터 로그가 없습니다."
        footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} pageSize={rowsPerPage} onPageSizeChange={(s) => { setRowsPerPage(s); setPage(1) }} />}
      />
    </div>
  )
}

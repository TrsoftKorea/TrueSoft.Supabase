import { useCallback, useEffect, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { callAdmin } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { TableCard, type Column } from '../../components/ui/DataTable'
import { Button } from '../../components/ui/Button'
import { AccountIdCell, PlayerLink } from '../../components/ui/PlayerLink'
import { StatusText, Tag } from '../../components/ui/StatusText'
import { formatDateTime } from '../../components/ui/format'
import { CancelWithdrawalDialog, type AccountTarget } from './AccountDialogs'
import { PLAYNANOO_BLOCKED, usePlaynanoo } from '../../lib/playnanoo'
import { own } from '../../lib/own'

const PLAYNANOO_CANCEL_BLOCKED = PLAYNANOO_BLOCKED.withdrawal_cancel_playnanoo

type Source = 'game' | 'web' | 'guest_inactive' | 'admin'

type WithdrawalRow = {
  account_id: string
  user_id: string
  display_name: string | null
  /** 신청 시각 — 이 칸이 생기기 전에 신청한 계정은 비어 있다. */
  requested_at: string | null
  /** 삭제 예정 시각. 지났으면 30분 안에 자동 작업이 지운다. */
  withdrawn_at: string
  source: Source | null
}

const SOURCE_LABEL: Record<Source, string> = {
  game: '게임',
  web: '고객센터 웹',
  guest_inactive: '오래 미접속 게스트',
  admin: '콘솔',
}

const isDue = (r: WithdrawalRow, now: number) => Date.parse(r.withdrawn_at) <= now

function remainingText(iso: string, now: number): string {
  const ms = Date.parse(iso) - now
  if (ms <= 0) return '곧 삭제'
  const min = Math.floor(ms / 60_000)
  const d = Math.floor(min / 1440)
  const h = Math.floor((min % 1440) / 60)
  const m = min % 60
  if (d > 0) return h > 0 ? `${d}일 ${h}시간` : `${d}일`
  if (h > 0) return m > 0 ? `${h}시간 ${m}분` : `${h}시간`
  return `${Math.max(1, m)}분`
}

/** 플레이어 목록의 「탈퇴 신청」 탭 — 삭제를 기다리는 계정, 삭제 임박 순. */
export default function WithdrawalsTab({
  target,
  report,
  onUnauthenticated,
  reloadKey,
}: {
  target: ProjectTarget
  report: (e: unknown, fallback: string) => void
  onUnauthenticated: () => void
  reloadKey: number
}) {
  const [rows, setRows] = useState<WithdrawalRow[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [cancelling, setCancelling] = useState<AccountTarget | null>(null)
  const playnanoo = usePlaynanoo(target)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await callAdmin<WithdrawalRow[]>(target, 'withdrawals.list'))
      setFailed(false)
      setNow(Date.now())
    } catch (e: unknown) {
      setFailed(true)
      report(e, '탈퇴 신청을 불러오지 못했습니다.')
    } finally {
      setLoading(false)
    }
  }, [target, report])

  useEffect(() => { void load() }, [load, reloadKey])
  // 남은 시간이 화면을 열어 둔 사이에도 줄어들게 한다.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  const sorted = [...rows].sort((a, b) => Date.parse(a.withdrawn_at) - Date.parse(b.withdrawn_at))

  const columns: Column<WithdrawalRow>[] = [
    { key: 'withdrawn_at', header: '삭제 예정 시각', kind: 'datetime', cell: (r) => formatDateTime(r.withdrawn_at) },
    { key: 'player', header: '플레이어', kind: 'name', cell: (r) => <PlayerLink accountId={r.account_id} name={r.display_name} userId={r.user_id} /> },
    { key: 'account_id', header: '계정 ID', kind: 'mono', cell: (r) => <AccountIdCell accountId={r.account_id} /> },
    {
      key: 'remaining', header: '남은 시간', kind: 'status',
      cell: (r) => <StatusText tone={isDue(r, now) ? 'bad' : Date.parse(r.withdrawn_at) - now < 86400_000 ? 'warn' : 'plain'}>{remainingText(r.withdrawn_at, now)}</StatusText>,
    },
    { key: 'requested_at', header: '신청 시각', kind: 'datetime', cell: (r) => (r.requested_at ? formatDateTime(r.requested_at) : null) },
    { key: 'source', header: '신청한 곳', kind: 'name', cell: (r) => (r.source ? <Tag>{own(SOURCE_LABEL, r.source) ?? r.source}</Tag> : null) },
    {
      key: 'actions', header: '', kind: 'actions', cell: (r) => (
        // 꺼진 버튼은 마우스를 올려도 글이 안 뜨는 브라우저가 있어 감싼 칸에 단다.
        <span title={playnanoo ? PLAYNANOO_CANCEL_BLOCKED : undefined}>
          <Button variant="outline" size="compact" disabled={playnanoo || isDue(r, now)}
            onClick={() => setCancelling({ accountId: r.account_id, userId: r.user_id, name: r.display_name })}>
            <Undo2 className="w-3.5 h-3.5" />탈퇴 취소
          </Button>
        </span>
      ),
    },
  ]

  return (
    <>
      {playnanoo && <p className="text-xs text-neutral-500">{PLAYNANOO_CANCEL_BLOCKED}</p>}
      <TableCard
        wide
        columns={columns}
        rows={sorted}
        rowKey={(r) => r.account_id}
        loading={loading}
        failed={failed}
        emptyText="탈퇴를 신청한 계정이 없습니다."
      />
      <CancelWithdrawalDialog
        target={target}
        who={cancelling}
        onUnauthenticated={onUnauthenticated}
        onClose={() => setCancelling(null)}
        onDone={() => { setCancelling(null); void load() }}
      />
    </>
  )
}

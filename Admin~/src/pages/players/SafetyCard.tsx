import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Flag, Loader2 } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { CardHeader, WhiteCard } from '../../components/ui/Card'
import { InfoList } from '../../components/ui/InfoList'
import { Pairs } from '../../components/ui/Pairs'
import { Button } from '../../components/ui/Button'
import { formatCount } from '../../components/ui/format'
import { reasonPairs, reportsPath } from '../Reports'
import { REASON_LABELS_FAILED, useReasonLabels } from '../../lib/reportReasons'

type Summary = {
  reports_received: number
  reports_received_open: number
  reports_by_reason: Record<string, number> | null
  reports_sent: number
  blocking: number
  blocked_by: number
}

/** 플레이어 상세 › 기본 정보의 신고·차단 요약. 신고는 처리 상태와 상관없이 전부 센다. */
export default function SafetyCard({ target, accountId, name, onUnauthenticated }: {
  target: ProjectTarget
  accountId: string
  name: string | null
  onUnauthenticated: () => void
}) {
  const navigate = useNavigate()
  const { labelOf, failed: reasonNamesFailed } = useReasonLabels(target)
  const [data, setData] = useState<Summary | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    setData(null)
    setFailed(false)
    try {
      setData(await callAdmin<Summary>(target, 'reports.getPlayerSummary', { accountId }))
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setFailed(true)
    }
  }, [target, accountId, onUnauthenticated])

  useEffect(() => { void load() }, [load])

  const reasons = reasonPairs(data?.reports_by_reason ?? null, labelOf)

  return (
    <WhiteCard className="p-5 space-y-3">
      <CardHeader
        title="신고·차단"
        actions={data ? (
          <span className="inline-flex gap-1.5">
            <Button size="sm" disabled={data.reports_received === 0} onClick={() => navigate(reportsPath(accountId, name))}>
              <Flag className="w-3.5 h-3.5" />받은 신고
            </Button>
            <Button size="sm" disabled={data.reports_sent === 0} onClick={() => navigate(reportsPath(accountId, name, true))}>
              <Flag className="w-3.5 h-3.5" />보낸 신고
            </Button>
          </span>
        ) : undefined}
      />
      {failed ? (
        <p className="text-sm text-red-600">
          신고·차단 기록을 불러오지 못했습니다.{' '}
          <button onClick={() => void load()} className="underline hover:text-red-700">다시 불러오기</button>
        </p>
      ) : !data ? (
        <div className="py-2 flex justify-center text-neutral-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
      ) : (
        <InfoList items={[
          { label: '받은 신고', value: `${formatCount(data.reports_received)}건` },
          { label: '처리 대기', value: `${formatCount(data.reports_received_open)}건` },
          { label: '보낸 신고', value: `${formatCount(data.reports_sent)}건` },
          { label: '차단 목록', value: `${formatCount(data.blocking)}명` },
          { label: '차단당함', value: `${formatCount(data.blocked_by)}명` },
          {
            label: '사유별 받은 신고', wide: true,
            value: reasons.length ? (
              <span className="block space-y-1">
                <Pairs wrap items={reasons} />
                {reasonNamesFailed && <span className="block text-xs text-amber-600">{REASON_LABELS_FAILED}</span>}
              </span>
            ) : null,
          },
        ]} />
      )}
    </WhiteCard>
  )
}

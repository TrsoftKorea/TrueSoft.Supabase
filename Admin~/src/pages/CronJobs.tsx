import { useCallback, useEffect, useState } from 'react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard } from '../components/ui/DataTable'
import { StatusText } from '../components/ui/StatusText'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { RefreshButton } from '../components/ui/FilterBar'
import { formatDateTime, formatCount } from '../components/ui/format'
import { DEFAULT_TIME_ZONE, useGameTimeZone } from '../lib/gameTime'
import { healthOf, scheduleInfo, type Job } from '../lib/cronHealth'
import { own } from '../lib/own'

// install.sql 이 등록하는 작업. 여기 없는 작업은 이름 그대로 보인다.
const JOB_LABELS: Record<string, string> = {
  'run-mail-schedules': '우편 예약·반복 발송',
  'deliver-open-mail-batches': '나중에 들어온 플레이어에게 우편 배달',
  'ts_leaderboard_rotate_due': '리더보드 회차 넘기기',
  'ts_chat_cleanup': '오래된 채팅 정리',
  'ts_match_lobby_cleanup': '끝난 매치 로비 정리',
  'ts_friend_request_cleanup': '오래 둔 친구 요청 취소',
  'cleanup-expired-mails': '만료된 우편 정리',
  'cleanup-user-data-logs': '7일 지난 데이터 로그 정리',
  'withdrawal-cleanup': '탈퇴 기한이 지난 계정 삭제',
  'withdrawal-overdue-check': '탈퇴 계정이 실제로 지워졌는지 확인',
  'guest-inactive-sweep': '오래 접속하지 않은 게스트 계정 삭제',
  'support-retention': '보관 기간이 지난 고객센터 문의 삭제',
  'support-retention-check': '고객센터 문의 정리가 제때 됐는지 확인',
  'cleanup-cron-run-details': '7일 지난 자동 작업 기록 정리',
  'ccu-snapshot': '동시접속자 기록',
  'usage-sync': 'Supabase 사용량 기록',
  'usage-sync-check': 'Supabase 사용량 기록이 제때 됐는지 확인',
  'purchase-refund-sync-google': '구글 환불 확인',
  'purchase-price-sync': '환율표·빈 결제 금액 채우기',
  'auth-config-sync': '로그인 설정 반영',
  'auth-config-sync-check': '로그인 설정 반영이 제때 됐는지 확인',
  'push-send': '남은 푸시 알림 보내기',
  'push-outbox-cleanup': '30일 지난 푸시 기록 정리',
}

export default function CronJobs({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [loadedAt, setLoadedAt] = useState<number>(Date.now())

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    setError('')
    try {
      setJobs(await callAdmin<Job[]>(target, 'jobs.list'))
      setLoadedAt(Date.now())
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '자동 작업 상태를 불러오지 못했습니다.')
      setJobs([])
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [target, onUnauthenticated])

  useEffect(() => { void load() }, [load])

  const tz = useGameTimeZone(target) ?? DEFAULT_TIME_ZONE
  const rows = jobs.map((j) => ({ j, h: healthOf(j, loadedAt), s: scheduleInfo(j.schedule, tz) }))
  const badCount = rows.filter((r) => r.h.bad).length

  return (
    <div className="space-y-4">
      <PageHeader
        title="자동 작업"
        description="서버가 정해진 시각마다 혼자 하는 일이 제때 돌고 있는지 봅니다."
        actions={<RefreshButton onClick={() => { void load() }} loading={loading} />}
      />
      <ErrorBanner message={error} onDismiss={() => setError('')} />

      <div className="flex flex-wrap items-center gap-3">
        {!loading && !failed && (
          badCount > 0
            ? <span className="rounded-md bg-red-50 border border-red-200 px-3 py-1.5 text-sm text-red-700">확인이 필요한 작업 {formatCount(badCount)}개</span>
            : <span className="rounded-md bg-emerald-50 border border-emerald-200 px-3 py-1.5 text-sm text-emerald-700">모든 작업이 정상입니다</span>
        )}
        <span className="text-xs text-neutral-500">조회 {formatDateTime(new Date(loadedAt).toISOString())}</span>
      </div>

      <TableCard
        columns={[
          {
            key: 'job', header: '작업', kind: 'name', cell: ({ j }) => (
              <>
                <div className="font-medium text-neutral-800">{own(JOB_LABELS, j.jobname) ?? j.jobname}</div>
                {own(JOB_LABELS, j.jobname) && <div className="text-xs text-neutral-400 font-mono">{j.jobname}</div>}
              </>
            ),
          },
          { key: 'schedule', header: '일정', kind: 'datetime', cell: ({ s }) => s.text },
          { key: 'health', header: '상태', kind: 'status', cell: ({ h }) => <StatusText tone={h.tone}>{h.label}</StatusText> },
          { key: 'last_start', header: '마지막 실행', kind: 'datetime', sortValue: ({ j }) => j.last_start, cell: ({ j }) => j.last_start ? formatDateTime(j.last_start) : null },
          { key: 'last_success', header: '마지막 성공', kind: 'datetime', sortValue: ({ j }) => j.last_success, cell: ({ j }) => j.last_success ? formatDateTime(j.last_success) : null },
          {
            key: 'failures', header: '24시간 실패', kind: 'number', cell: ({ j }) => (
              <span className={j.failures_24h > 0 ? 'text-red-600 font-medium' : 'text-neutral-500'}>
                {formatCount(j.failures_24h)} / {formatCount(j.runs_24h)}회
              </span>
            ),
          },
        ]}
        rows={rows}
        rowKey={({ j }) => j.jobname}
        loading={loading}
        failed={failed}
        emptyText="등록된 자동 작업이 없습니다."
        expand={({ j }) => {
          const message = j.last_status === 'failed' ? j.last_message : j.last_failure_message
          if (!message) return null
          return (
            <>
              <div className="text-xs text-neutral-500 mb-1">{j.last_status === 'failed' ? '마지막 실행의 오류' : '최근 24시간 안의 마지막 오류'}</div>
              <pre className="text-xs text-red-700 whitespace-pre-wrap break-all font-mono">{message}</pre>
            </>
          )
        }}
      />
    </div>
  )
}

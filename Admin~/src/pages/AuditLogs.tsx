import { Select } from '../components/ui/Select'
import { Fragment, useEffect, useRef, useState, useCallback } from 'react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { inputCls } from '../components/ui/Input'
import { TableFooter } from '../components/ui/TableFooter'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard } from '../components/ui/DataTable'
import { Pairs } from '../components/ui/Pairs'
import { Segmented } from '../components/ui/Segmented'
import { Tag } from '../components/ui/StatusText'
import { DateRangePicker } from '../components/ui/DateRangePicker'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { FilterBar, FilterField, RefreshButton, SearchActions } from '../components/ui/FilterBar'
import { PlayerLink } from '../components/ui/PlayerLink'
import { formatDateTime, formatTotal, pairsText } from '../components/ui/format'

// via 'ai' = 운영자가 연결한 AI 가 한 일. 없으면(null) 콘솔에서 한 일.
type AuditRow = { id: number; email: string; action: string; params: Record<string, unknown>; created_at: string; via?: string | null }
type Via = '' | 'console' | 'ai'
const VIA_OPTIONS: { v: Via; label: string }[] = [{ v: '', label: '전체' }, { v: 'console', label: '콘솔' }, { v: 'ai', label: 'AI' }]
type AuditData = { rows: AuditRow[]; total: number; pageSize: number }

const CATEGORIES: { key: string; label: string }[] = [
  { key: '', label: '전체' },
  { key: 'mails', label: '우편' },
  { key: 'players', label: '플레이어' },
  { key: 'userData', label: '플레이어 데이터' },
  { key: 'coupons', label: '쿠폰' },
  { key: 'purchases', label: '결제' },
  { key: 'chat', label: '채팅' },
  { key: 'bannedWords', label: '금칙어' },
  { key: 'gameItems', label: '아이템 카탈로그' },
  { key: 'servers', label: '게임 서버' },
  { key: 'leaderboard', label: '리더보드' },
  { key: 'remoteConfig', label: '원격 설정' },
  { key: 'schema', label: '변경 관리' },
  { key: 'matchRewards', label: '매치 기록' },
  { key: 'friends', label: '친구 설정' },
  { key: 'matchLobby', label: '매치 로비 설정' },
  { key: 'settings', label: '설정' },
  { key: 'withdrawal', label: '탈퇴 설정' },
  { key: 'operators', label: '운영자' },
]

// 기록에는 서버 요청 이름이 남는다. 화면에서는 운영자가 읽을 수 있는 말로 바꿔 보여주고,
// 여기 없는 이름은 원문 그대로 둔다(새 기능이 생겨도 기록이 숨지 않게).
const ACTION_LABELS: Record<string, string> = {
  'ai.request': 'AI 요청(승인 대기)',
  'aiPending.approve': 'AI 요청 승인',
  'aiPending.reject': 'AI 요청 거절',
  'servers.upsert': '게임 서버 추가·수정',
  'bannedWords.add': '금칙어 추가',
  'bannedWords.delete': '금칙어 삭제',
  'purchases.syncRefunds': '구글 환불 확인',
  'operators.upsert': '운영자 추가',
  'operators.setPassword': '운영자 비밀번호 설정',
  'operators.setDisabled': '운영자 비활성화·복구',
  'operators.delete': '운영자 삭제',
  'gameItems.upsert': '아이템 추가·수정',
  'gameItems.delete': '아이템 삭제',
  'players.ban': '플레이어 차단',
  'players.unban': '플레이어 차단 해제',
  'players.setDisplayName': '닉네임 변경',
  'userData.update': '플레이어 데이터 수정',
  'userData.restore': '플레이어 데이터 되돌리기',
  'userData.reset': '플레이어 데이터 초기화',
  'userData.setDescription': '데이터 필드 설명 변경',
  'remoteConfig.stageNew': '원격 설정 추가(대기)',
  'remoteConfig.stageMeta': '원격 설정 수정(대기)',
  'remoteConfig.stageItem': '원격 설정 값 수정(대기)',
  'remoteConfig.stageItemDelete': '원격 설정 값 삭제(대기)',
  'remoteConfig.stageDelete': '원격 설정 삭제(대기)',
  'chat.deleteMessage': '채팅 메시지 삭제',
  'chat.notice': '채팅 공지',
  'chat.mute': '채팅 금지',
  'chat.unmute': '채팅 금지 해제',
  'reports.setStatus': '신고 처리',
  'reports.setReasonLabel': '신고 사유 이름',
  'purchaseProducts.set': '결제 상품 저장',
  'purchaseProducts.delete': '결제 상품 삭제',
  'mails.settingsUpdate': '우편 설정 변경',
  'friends.settingsUpdate': '친구 설정 변경',
  'matchLobby.settingsUpdate': '매치 로비 설정 변경',
  'requestLimit.settingsUpdate': '요청 제한 설정 변경',
  'requestLimit.unblock': '요청 제한 해제',
  'appGate.update': '점검·최소 버전 설정 변경',
  'maintenanceAllow.add': '점검 통과 테스트 플레이어 추가',
  'maintenanceAllow.remove': '점검 통과 테스트 플레이어 삭제',
  'operatorAccounts.set': '테스트 플레이어 저장',
  'operatorAccounts.remove': '테스트 플레이어 삭제',
  'players.resetAll': '플레이어 전체 초기화',
  'remoteConfig.setOperatorValue': '원격 설정 테스트 플레이어 값 변경',
  'remoteConfig.setDescription': '원격 설정 설명 변경',
  'remoteConfig.reorder': '원격 설정 순서 변경',
  'remoteConfig.setFieldMeta': '원격 설정 필드 설명·순서 변경',
  'withdrawals.cancel': '탈퇴 취소',
  'withdrawals.deleteNow': '계정 바로 삭제',
  'support.reply': '고객센터 답변',
  'support.setStatus': '문의 상태 변경',
  'supportCategories.upsert': '고객센터 분류 저장',
  'supportFaqs.upsert': '자주 묻는 질문 저장',
  'supportFaqs.delete': '자주 묻는 질문 삭제',
  'supportFaqs.reorder': '자주 묻는 질문 순서 변경',
  'supportFaqs.setActive': '자주 묻는 질문 켜기·끄기',
  'legal.save': '약관·방침 저장',
  'legal.publish': '약관·방침 게시',
  'legal.delete': '약관·방침 작성 중인 버전 삭제',
  'supportCategories.setActive': '고객센터 분류 켜기·끄기',
  'push.updateTrigger': '푸시 알림 문구 변경',
  'push.updateAd': '광고성 푸시 표시 변경',
  'withdrawal.settingsUpdate': '탈퇴 기준 시간대 변경',
  'game.settingsUpdate': '프로젝트 시간대·언어·탈퇴 설정 변경',
  'settings.setServerConfig': '서비스 연결값 변경',
  'settings.setServiceEnabled': '서비스 사용 켜기·끄기',
  'settings.syncAuth': '로그인 설정 다시 반영',
  'settings.setConsoleColor': '프로젝트 색 변경',
  'settings.setConsoleIdentity': '프로젝트 이름·아이콘 변경',
  'project.activate': '새 프로젝트 만들기',
  'project.revealSecretKey': 'Secret key 보기',
  'project.issueGeneratorToken': '생성기 토큰 발급',
  'matchRewards.upsert': '매치 게임 코드 추가·수정',
  'matchRewards.delete': '매치 게임 코드 삭제',
  'coupons.create': '쿠폰 생성',
  'coupons.update': '쿠폰 수정',
  'coupons.delete': '쿠폰 삭제',
  'mails.upsertCategory': '우편 분류 추가·수정',
  'mails.deleteCategory': '우편 분류 삭제',
  'mails.send': '우편 발송',
  'mails.recallBatch': '우편 취소',
  'mails.deleteMails': '우편 삭제',
  'mails.closeBatch': '우편 배달 멈춤',
  'mails.createSchedule': '우편 예약 등록',
  'mails.setScheduleActive': '우편 예약 켜기·끄기',
  'mails.deleteSchedule': '우편 예약 삭제',
  'schema.discardDraft': '대기 변경 버리기',
  'schema.publish': '변경 게시',
  'schema.revertVersion': '이전 버전으로 되돌리기',
  'schema.stage': '변경 대기열에 담기',
  'leaderboard.rotate': '리더보드 회차 넘기기',
  'leaderboard.setScore': '리더보드 점수 수정',
  'leaderboard.deleteScore': '리더보드 점수 삭제',
  'leaderboard.setPlayerData': '리더보드 플레이어 데이터 수정',
}

// 요청 인자 이름도 같은 원칙 — 아는 것만 바꾸고 모르는 이름은 그대로 둔다.
const PARAM_LABELS: Record<string, string> = {
  accountId: '계정 ID', accountIds: '받는 플레이어', bannedUntil: '차단 종료', banMessage: '차단 메시지',
  displayName: '이름', title: '제목', content: '내용', code: '코드', key: '키', email: '이메일',
  id: '번호', kind: '종류', words: '단어', channelId: '채널', minutes: '분', reason: '사유',
  serverCode: '서버 코드', serverId: '서버', allowTransfers: '이전 받기', disabled: '비활성화',
  category: '분류', items: '보상', expiresAt: '만료', expiresDays: '보관 일수', mailExpiresDays: '우편 보관 일수',
  isActive: '켜짐', maxUses: '최대 사용 횟수', mode: '방식', localized: '다국어',
  scheduleType: '예약 방식', scheduledAt: '예약 시각', repeatTime: '반복 시각', repeatUnit: '반복 단위',
  repeatDow: '반복 요일', repeatDom: '반복 날짜', patch: '바꾼 값', score: '점수', rotationCount: '회차',
  data: '데이터', gameCode: '게임 코드', winItems: '승리 보상', mailTitle: '우편 제목', mailContent: '우편 내용',
  createOnly: '새로 추가만', label: '메모', versionId: '버전', feature: '대상', action: '작업',
  objectName: '이름', params: '세부', itemKey: '항목 키', itemValue: '항목 값', enabled: '켜짐',
  requiresAuth: '로그인 필요', color: '색', icon: '아이콘', secretValue: '값', newPassword: '새 비밀번호',
  userId: '유저 ID', note: '메모', maintenanceBypass: '점검 통과', versionBypass: '버전 통과',
  hideFromStats: '순위·통계 제외', configPreview: '원격 설정 미리 받기', testRecipient: '시험 우편 받기', valueJson: '값',
}
const paramLabel = (k: string) => PARAM_LABELS[k] ?? k

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

function scalarText(v: unknown): string {
  if (typeof v === 'string' && ISO_RE.test(v)) return formatDateTime(v)
  if (typeof v === 'boolean') return v ? '예' : '아니오'
  if (v === null || v === undefined || v === '') return '—'
  return String(v)
}

/** 상세 칸 한 줄 요약 — 이름과 값의 쌍. 전체 값은 행을 펼쳐서 본다. */
function paramsPairs(p: Record<string, unknown>): { label: string; value: string }[] {
  return Object.entries(p).map(([k, v]) => ({
    label: paramLabel(k),
    value: Array.isArray(v) ? `${v.length}개` : v !== null && typeof v === 'object' ? '{…}' : scalarText(v),
  }))
}

export default function AuditLogs({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [via, setVia] = useState<Via>('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AuditData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  // 쪽을 빠르게 넘기면 늦게 온 앞 쪽 응답이 지금 쪽을 덮는다. 마지막 요청만 반영한다.
  const loadReq = useRef(0)
  const load = useCallback(async () => {
    const req = ++loadReq.current
    setLoading(true)
    setFailed(false)
    try {
      const res = await callAdmin<AuditData>(target, 'audit.list', {
        search, category, startDate: dateFrom || null, endDate: dateTo || null, page, ...(via ? { via } : {}),
      })
      if (req === loadReq.current) setData(res)
    } catch (e: unknown) {
      if (req !== loadReq.current) return
      report(e, '운영 기록을 불러오지 못했습니다.')
      setData(null)
      setFailed(true)
    } finally {
      if (req === loadReq.current) setLoading(false)
    }
  }, [target, search, category, via, dateFrom, dateTo, page, report])

  useEffect(() => { void load() }, [load])

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const pageSize = data?.pageSize ?? 50
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const submitSearch = () => { setSearch(searchInput.trim()); setPage(1) }
  const resetSearch = () => { setSearchInput(''); setSearch(''); setCategory(''); setVia(''); setDateFrom(''); setDateTo(''); setPage(1) }

  return (
    <div className="space-y-4">
      <PageHeader title="운영 기록" description="운영 도구에서 누가 언제 무엇을 바꿨는지 봅니다." />
      <ErrorBanner message={error} onDismiss={() => setError('')} />

      <WhiteCard className="p-4">
        <FilterBar>
          <FilterField label="기간">
            <DateRangePicker start={dateFrom || null} end={dateTo || null} onApply={(s, e) => { setDateFrom(s ?? ''); setDateTo(e ?? ''); setPage(1) }} />
          </FilterField>
          <FilterField label="종류">
            <Select
              value={category}
              onChange={(v) => { setCategory(v); setPage(1) }}
              className="w-44"
            >
              {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </FilterField>
          <FilterField label="출처">
            <Segmented value={via} onChange={(v) => { setVia(v); setPage(1) }} options={VIA_OPTIONS} />
          </FilterField>
          <FilterField label="운영자·내용" className="flex-1 min-w-[200px]">
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submitSearch()}
              className={inputCls + ' w-full'}
            />
          </FilterField>
          <SearchActions onSearch={submitSearch} onReset={resetSearch} loading={loading} />
          <RefreshButton className="ml-auto" onClick={() => void load()} loading={loading} />
        </FilterBar>
      </WhiteCard>

      <TableCard
        wide
        columns={[
          { key: 'at', header: '시각', kind: 'datetime', cell: (r) => formatDateTime(r.created_at) },
          {
            key: 'email', header: '운영자', kind: 'name',
            cell: (r) => r.via === 'ai'
              ? <span className="inline-flex items-center gap-1.5"><Tag tone="brand" title="운영자가 연결한 AI 가 한 일">AI</Tag>{r.email}</span>
              : r.email,
          },
          { key: 'action', header: '한 일', kind: 'name', cell: (r) => <span title={r.action}>{ACTION_LABELS[r.action] ?? r.action}</span> },
          {
            key: 'params', header: '내용', kind: 'text',
            full: (r) => pairsText(paramsPairs(r.params)),
            cell: (r) => { const p = paramsPairs(r.params); return p.length ? <Pairs items={p} /> : null },
          },
        ]}
        rows={rows}
        rowKey={(r) => String(r.id)}
        loading={loading}
        failed={failed}
        emptyText="운영 기록이 없습니다."
        expand={(r) => Object.keys(r.params).length === 0 ? null : (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
            {Object.entries(r.params).map(([k, v]) => (
              <Fragment key={k}>
                <dt className="text-neutral-500 whitespace-nowrap" title={k}>{paramLabel(k)}</dt>
                <dd className="text-neutral-700 break-all">
                  {k === 'accountId' && typeof v === 'string'
                    ? <PlayerLink accountId={v}>{v}</PlayerLink>
                    : v !== null && typeof v === 'object'
                    ? <pre className="whitespace-pre-wrap font-mono">{JSON.stringify(v, null, 2)}</pre>
                    : scalarText(v)}
                </dd>
              </Fragment>
            ))}
          </dl>
        )}
        footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} />}
      />
    </div>
  )
}

import { Select } from '../components/ui/Select'
import { Fragment, useEffect, useRef, useState, useCallback } from 'react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import { AccountNameList, AccountNamesProvider, collectAccountIds, useAccountNames } from '../lib/accountNames'
import type { ProjectTarget } from '../lib/projectTarget'
import { WhiteCard } from '../components/ui/Card'
import { inputCls } from '../components/ui/Input'
import { TableFooter, usePageSize } from '../components/ui/TableFooter'
import { PageHeader } from '../components/ui/PageHeader'
import { TableCard, type TableSort } from '../components/ui/DataTable'
import { Pairs } from '../components/ui/Pairs'
import { Segmented } from '../components/ui/Segmented'
import { Tag, Tags } from '../components/ui/StatusText'
import { DateRangePicker } from '../components/ui/DateRangePicker'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { FilterBar, FilterField, RefreshButton, SearchActions } from '../components/ui/FilterBar'
import { PlayerLink } from '../components/ui/PlayerLink'
import { formatDateTime, formatTotal, pairsText } from '../components/ui/format'
import { paramLabel, paramValueLabel } from '../lib/paramLabels'
import { own } from '../lib/own'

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
  'dataFields.add': '데이터 필드 추가 담기',
  'dataFields.update': '데이터 필드 수정 담기',
  'leaderboardFields.add': '리더보드 필드 추가 담기',
  'leaderboardFields.update': '리더보드 필드 수정 담기',
  'leaderboard.rotate': '리더보드 회차 넘기기',
  'leaderboard.setScore': '리더보드 점수 수정',
  'leaderboard.deleteScore': '리더보드 점수 삭제',
  'leaderboard.setPlayerData': '리더보드 플레이어 데이터 수정',
}


const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

function scalarText(v: unknown, k = '', action = ''): string {
  if (typeof v === 'string' && ISO_RE.test(v)) return formatDateTime(v)
  if (typeof v === 'boolean') return v ? '예' : '아니오'
  if (v === null || v === undefined || v === '') return '—'
  return paramValueLabel(k, String(v), action)
}

/** 상세 칸 한 줄 요약 — 이름과 값의 쌍. 전체 값은 행을 펼쳐서 본다. */
function paramsPairs(p: Record<string, unknown>, action: string): { label: string; value: string }[] {
  return Object.entries(p).map(([k, v]) => ({
    label: paramLabel(k),
    value: Array.isArray(v) ? `${v.length}개` : v !== null && typeof v === 'object' ? '{…}' : scalarText(v, k, action),
  }))
}

// 펼친 인자 — 이름은 공용 이름표로, 묶음 값도 JSON 글 대신 이름표 목록으로 보인다(영어 키가 화면에 나오지 않게).
// 칸 이름이 키인 값(바꾼 값·지금 값)은 게임 데이터 필드 이름 그대로, 언어별 문구는 언어 표시 + 안쪽 목록.
const NAME_KEYED = new Set(['patch', 'before', 'data', 'meta', 'valueJson', 'itemValue'])
const LOCALIZED_KEYS = new Set(['localized', 'maintenanceLocalized'])

/** 「한 일」 — 이름표가 없는 옛 작업은 「그 밖의 작업」 옆에 작업 이름을 작게 붙여 알아볼 수 있게. */
function ActionName({ action }: { action: string }) {
  const label = own(ACTION_LABELS, action)
  if (label) return <span title={action}>{label}</span>
  return <span className="inline-flex items-baseline gap-1.5">그 밖의 작업<span className="font-mono text-xs text-neutral-500">{action}</span></span>
}

function ParamList({ params, action, rawKeys = false }: { params: Record<string, unknown>; action: string; rawKeys?: boolean }) {
  // AI 요청 기록(ai.request)의 「세부」는 같은 줄 「작업」(그 요청의 action) 기준으로 읽는다 — 값 이름표가 action 마다 다르다.
  const sibling = action === 'ai.request' && typeof params['action'] === 'string' ? params['action'] : ''
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
      {Object.entries(params).map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-neutral-500 whitespace-nowrap">{rawKeys ? k : paramLabel(k)}</dt>
          <dd className="text-neutral-700 break-all"><ParamValue k={k} v={v} action={action} sibling={sibling} /></dd>
        </Fragment>
      ))}
    </dl>
  )
}

function ParamValue({ k, v, action, sibling = '' }: { k: string; v: unknown; action: string; sibling?: string }) {
  if (k === 'accountIds' && Array.isArray(v) && v.every((x) => typeof x === 'string')) return <AccountNameList ids={v as string[]} />
  if (k === 'accountId' && typeof v === 'string') return <PlayerLink accountId={v}>{v}</PlayerLink>
  // AI 요청 기록의 「작업」은 action 이름 — 운영 기록과 같은 이름표로.
  if (action === 'ai.request' && k === 'action' && typeof v === 'string') return <ActionName action={v} />
  if (Array.isArray(v)) {
    // 빈 목록도 칸이 비어 보이지 않게 — 「없음」인지 「못 그림」인지 갈리게 개수로.
    if (v.length === 0) return <>0개</>
    if (v.every((x) => x !== null && typeof x === 'object' && 'key' in (x as object))) {
      return <Tags wrap items={(v as { key?: unknown; count?: unknown }[]).map((x) => `${String(x.key)} ×${String(x.count ?? 1)}`)} />
    }
    if (v.every((x) => x === null || typeof x !== 'object')) return <Tags wrap items={v.map((x) => scalarText(x, k, action))} />
    return <>{v.map((x, i) => <ParamValue key={i} k={k} v={x} action={action} />)}</>
  }
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (LOCALIZED_KEYS.has(k)) {
      return (
        <span className="block space-y-1">
          {Object.entries(o).map(([lang, body]) => (
            <span key={lang} className="flex items-start gap-1.5">
              <Tag>{lang}</Tag>
              {body !== null && typeof body === 'object' ? <ParamList params={body as Record<string, unknown>} action={action} /> : <span>{scalarText(body)}</span>}
            </span>
          ))}
        </span>
      )
    }
    // AI 요청 기록의 「세부」는 그 요청 action 의 인자다.
    const inner = action === 'ai.request' && k === 'params' ? sibling : action
    return <ParamList params={o} action={inner} rawKeys={NAME_KEYED.has(k)} />
  }
  return <>{scalarText(v, k, action)}</>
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
  const [rowsPerPage, setRowsPerPage] = usePageSize('audit')
  const [timeSort, setTimeSort] = useState<TableSort | null>(null)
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
      const res = await callAdmin<AuditData>(target, 'audit.list', { pageSize: rowsPerPage, order: timeSort?.dir ?? null,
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
  }, [target, search, category, via, dateFrom, dateTo, page, timeSort, rowsPerPage, report])

  useEffect(() => { void load() }, [load])

  const rows = data?.rows ?? []
  const accountNames = useAccountNames(target, collectAccountIds(rows.map((r) => r.params)))
  const total = data?.total ?? 0
  const pageSize = data?.pageSize ?? rowsPerPage
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const submitSearch = () => { setSearch(searchInput.trim()); setPage(1) }
  const resetSearch = () => { setSearchInput(''); setSearch(''); setCategory(''); setVia(''); setDateFrom(''); setDateTo(''); setPage(1) }

  return (
    <AccountNamesProvider names={accountNames}>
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
          { key: 'at', header: '시각', kind: 'datetime', sortValue: (r) => r.created_at, cell: (r) => formatDateTime(r.created_at) },
          {
            key: 'email', header: '운영자', kind: 'name',
            cell: (r) => r.via === 'ai'
              ? <span className="inline-flex items-center gap-1.5"><Tag tone="brand" title="운영자가 연결한 AI 가 한 일">AI</Tag>{r.email}</span>
              : r.email,
          },
          { key: 'action', header: '한 일', kind: 'name', cell: (r) => <ActionName action={r.action} /> },
          {
            key: 'params', header: '내용', kind: 'text',
            full: (r) => pairsText(paramsPairs(r.params, r.action)),
            cell: (r) => { const p = paramsPairs(r.params, r.action); return p.length ? <Pairs items={p} /> : null },
          },
        ]}
        rows={rows}
        rowKey={(r) => String(r.id)}
        sort={{ value: timeSort, onChange: (s) => { setTimeSort(s); setPage(1) } }}
        loading={loading}
        failed={failed}
        emptyText="운영 기록이 없습니다."
        expand={(r) => Object.keys(r.params).length === 0 ? null : <ParamList params={r.params} action={r.action} />}
        footer={<TableFooter summary={formatTotal(total)} page={page} totalPages={totalPages} onPageChange={setPage} pageSize={rowsPerPage} onPageSizeChange={(s) => { setRowsPerPage(s); setPage(1) }} />}
      />
    </div>
    </AccountNamesProvider>
  )
}

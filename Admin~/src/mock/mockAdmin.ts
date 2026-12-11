// 가짜 데이터 모드 — 서버 대신 콘솔 요청에 답한다. 화면 모양을 확인하는 용도라 숫자는 그럴듯하게만 만든다.
// 일반 빌드에는 들어가지 않는다(lib/api 가 __MOCK__ 일 때만 이 파일을 불러온다).
// 새 화면을 가짜 데이터로 보려면 HANDLERS 에 그 화면의 action 을 더한다. 없는 action 은 빈 목록으로 답한다.
import type { ProjectTarget } from '../lib/projectTarget'
import { UNNAMED_PROJECT } from '../lib/unnamedProject'
import { DATA_FIELD_DESCRIPTION_MAX, LINE_BREAK, REMOTE_FIELD_DESCRIPTION_MAX } from '../lib/fieldDescription'
import { elementField, elementFits, type CollectionKind } from '../lib/gameItems'
import { normFieldType } from '../lib/fieldType'

const MOCK_EMAIL = 'mock@local'

/** 로그인 표 모양만 갖춘 가짜 토큰. 서버로 나가지 않는다 — 만료 시각·이메일을 읽는 코드가 그대로 돌게 하려는 것. */
export function mockToken(): string {
  const payload = btoa(JSON.stringify({ email: MOCK_EMAIL, exp: Math.floor(Date.now() / 1000) + 24 * 3600 }))
  return `mock.${payload.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.mock`
}

// ── 가짜 데이터의 규칙 ──────────────────────────────────────────────────────
// 1. 같은 날짜·시각은 어느 기간으로 봐도 같은 값 — 값은 기간이 아니라 날짜·시각에서만 나온다(hash).
// 2. 나눈 값의 합 = 전체(신규+재방문 = 전체, 서버별·플랫폼별 합 = 지금 접속자).
// 3. 복귀 ≤ 재방문, 리텐션 가입 인원 = 그날 신규, 다시 온 사람 ≤ 가입 인원이고 날이 갈수록 줄어든다.
// 4. 같은 숫자는 화면끼리 같다(대시보드 오늘 신규·활동 = 통계의 오늘 값). 매출은 긴 기간 합 ≥ 짧은 기간 합.
// 5. 동시접속자 긴 기간의 점 = 그 구간 5분 값의 최고치, 기간 최고치 = 그래프의 최고 점.

/** 문자열 → [0,1) 고정 난수. 같은 입력이면 언제나 같은 값. */
function hash(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return ((h >>> 0) % 100000) / 100000
}

const kstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86400_000).toISOString().slice(0, 10)

// ── 일별 접속 ──
function dayStats(day: string) {
  const isNew = Math.round(20 + hash(`new:${day}`) * 25)
  const returning = Math.round(140 + hash(`ret:${day}`) * 60)
  const comeback = Math.min(returning, Math.round(hash(`cb:${day}`) * 9))
  return { day, total: isNew + returning, new: isNew, returning, comeback }
}

/** 가입일 day 의 신규 중 n 일째에 다시 온 사람. n 이 커질수록 줄어든다(앞 날 값을 넘지 않게 누적 최소). */
function keptOf(day: string, size: number, n: number, offsets: number[]): number {
  let kept = size
  for (const o of offsets) {
    if (o > n) break
    const rate = Math.max(0.05, 0.55 * Math.pow(o, -0.35) + (hash(`kept:${day}:${o}`) - 0.5) * 0.06)
    kept = Math.min(kept, Math.round(size * rate))
  }
  return kept
}

// 가입 플랫폼별 몫. 같은 숫자를 같은 몫으로 나누므로 플랫폼별 값을 다 더하면 전체와 같다(규칙 2).
// Windows 가입자는 두지 않는다 — 기록이 없는 플랫폼 버튼이 빠지는 모습을 보이려는 것.
const SIGNUP_SHARE: [string, number][] = [['android', 0.64], ['ios', 0.36]]

function activityStats(days: number, signupPlatform = '') {
  const today = kstToday()
  const daily = Array.from({ length: days }, (_, i) => dayStats(addDays(today, i - days + 1)))
  const offsets = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 21, 30, 45, 60]
  const retention = [...daily].reverse().map((d, age) => ({
    day: d.day,
    size: d.new,
    kept: offsets.map((o) => (o >= age ? null : keptOf(d.day, d.new, o, offsets))),
  }))
  const first_day = daily[0]?.day ?? null
  // 실제 서버처럼 이 기간에 기록이 있는 가입 플랫폼만 — 거르기와 상관없이 같다.
  const signup_platforms = SIGNUP_SHARE.map(([k]) => k).filter((k) => daily.some((d) => (split(d.total, SIGNUP_SHARE)[k] ?? 0) > 0))
  if (!signupPlatform) return { today, daily, offsets, retention, first_day, signup_platforms }
  const part = (n: number) => split(n, SIGNUP_SHARE)[signupPlatform] ?? 0
  return {
    today, offsets, first_day, signup_platforms,
    daily: daily.map((d) => {
      const isNew = part(d.new), returning = part(d.returning)
      return { day: d.day, total: isNew + returning, new: isNew, returning, comeback: Math.min(part(d.comeback), returning) }
    }),
    retention: retention.map((c) => {
      const size = part(c.size)
      return { day: c.day, size, kept: c.kept.map((k) => (k === null ? null : Math.min(part(k), size))) }
    }),
  }
}

// ── 국가별 매출 ── 하루·나라별 결제는 날짜에서만 나온다(규칙 1) → 긴 기간 합은 짧은 기간 합보다 작아질 수 없다.
const COUNTRIES: [string, number][] = [['KR', 1], ['JP', 0.35], ['US', 0.25], ['TW', 0.15], ['DE', 0.06], ['unknown', 0.03]]
const PRICES = [1100, 3300, 5500, 9900, 33000, 119000]

function revenueStats(days: number) {
  const today = kstToday()
  const rows = COUNTRIES.map(([country, weight]) => {
    let purchases = 0
    let krw = 0
    for (let i = 0; i < days; i++) {
      const day = addDays(today, -i)
      const count = Math.floor(hash(`pay:${country}:${day}`) * 6 * weight)
      for (let k = 0; k < count; k++) krw += PRICES[Math.floor(hash(`price:${country}:${day}:${k}`) * PRICES.length)]!
      purchases += count
    }
    // 결제자는 건수보다 적다(한 사람이 여러 번 산다).
    return { country, revenue_krw: krw, purchases, payers: Math.ceil(purchases * 0.6) }
  }).filter((r) => r.purchases > 0).sort((a, b) => b.revenue_krw - a.revenue_krw)
  // 금액 모름 — 구매 내역 표본의 40일 전 옛 방식 iOS 결제 한 건. 실제 SQL 처럼 건수에는 들어가고 금액은 0원이다.
  const unknownAmount = days > 40 ? 1 : 0
  const kr = rows.find((r) => r.country === 'KR')
  if (kr) kr.purchases += unknownAmount
  return {
    days,
    total_krw: rows.reduce((s, r) => s + r.revenue_krw, 0),
    purchases: rows.reduce((s, r) => s + r.purchases, 0),
    payers: rows.reduce((s, r) => s + r.payers, 0),
    unknown_amount: kr ? unknownAmount : 0,
    countries: rows,
  }
}

// ── 일일 채팅 ── 종류별 개수는 날짜에서만 나오고 total 은 그 합이다.
const CHAT_KINDS: [string, number][] = [['global', 900], ['server', 500], ['group', 160], ['direct', 220]]

function chatStats(days: number) {
  const today = kstToday()
  const daily = Array.from({ length: days }, (_, i) => {
    const day = addDays(today, i - days + 1)
    const by_kind = Object.fromEntries(CHAT_KINDS.map(([k, base]) => [k, Math.round(base * (0.6 + hash(`chat:${k}:${day}`) * 0.8))]))
    return { day, total: Object.values(by_kind).reduce((s, v) => s + v, 0), by_kind }
  })
  return { daily, first_day: daily[0]?.day ?? null }
}

// ── 서비스 연결 켜기/끄기 ── Sign in with Apple 은 켜 두고 값을 비워, 필수 값이 빠진 모습(빨간 없음)이 보이게 한다.
let mockServices: Record<string, boolean> = { signin: true }
let mockAuthSync: { finishedAt: string | null; ok: boolean | null; message: string | null } = {
  finishedAt: addDays(kstToday(), -1) + 'T10:50:00+09:00', ok: true, message: '기본 설정 · Google · 돌아올 주소',
}

// ── 점검·최소 버전 ── 꺼 둔 상태로, 점검 통과 테스트 플레이어 둘(하나는 닉네임 없음)을 보인다.
type MockGate = {
  android_min_version: string | null; ios_min_version: string | null
  android_store_url: string | null; ios_store_url: string | null
  maintenance_enabled: boolean; maintenance_starts_at: string | null; maintenance_ends_at: string | null
  maintenance_message: string; maintenance_localized: Record<string, string>
  updated_at: string | null; updated_by: string | null
}
let appGate: MockGate = {
  android_min_version: '1.4.0', ios_min_version: null, android_store_url: null, ios_store_url: null,
  maintenance_enabled: false, maintenance_starts_at: null, maintenance_ends_at: null,
  maintenance_message: '', maintenance_localized: {}, updated_at: null, updated_by: null,
}
// 다른 운영자가 화면을 연 사이 바꾼 경우를 재현한다 — 브라우저 콘솔에서 __mockAppGateEdit({ maintenance_enabled: true }).
;(globalThis as { __mockAppGateEdit?: (patch: Partial<MockGate>) => void }).__mockAppGateEdit = (patch) => {
  appGate = { ...appGate, ...patch, updated_at: new Date().toISOString(), updated_by: 'other@local' }
}
const appGateView = () => ({
  ...appGate,
  maintenance_active: appGate.maintenance_enabled
    && (!appGate.maintenance_starts_at || Date.parse(appGate.maintenance_starts_at) <= Date.now()),
})
// ── 테스트 플레이어 ── QA 폰 하나(권한 대부분), 계정이 사라진 유저 ID 하나(점검 통과만). 점검 통과 2명, 시험 우편 1명.
type MockOperatorAccount = {
  user_id: string; note: string; account_id: string | null; display_name: string | null
  maintenance_bypass: boolean; version_bypass: boolean; hide_from_stats: boolean; config_preview: boolean; test_recipient: boolean
  created_at: string; created_by: string | null; updated_at: string
}
let operatorAccounts: MockOperatorAccount[] = [
  {
    user_id: '1094471', note: 'QA 폰', account_id: 'a9', display_name: '용사김',
    maintenance_bypass: true, version_bypass: true, hide_from_stats: true, config_preview: true, test_recipient: true,
    created_at: addDays(kstToday(), -3) + 'T14:00:00+09:00', created_by: MOCK_EMAIL, updated_at: addDays(kstToday(), -3) + 'T14:00:00+09:00',
  },
  {
    user_id: '109876543210987654321', note: '', account_id: null, display_name: null,
    maintenance_bypass: true, version_bypass: false, hide_from_stats: false, config_preview: false, test_recipient: false,
    created_at: addDays(kstToday(), -1) + 'T09:30:00+09:00', created_by: MOCK_EMAIL, updated_at: addDays(kstToday(), -1) + 'T09:30:00+09:00',
  },
]
// 탈퇴 신청 — 신청한 곳마다 하나씩, 삭제 예정이 지난 게스트(곧 삭제)와 신청 시각이 없는 옛 신청도.
// a4 는 플레이어 목록의 탈퇴 예약 계정과 같다.
const wdAt = (daysAhead: number, hm: string) => `${addDays(kstToday(), daysAhead)}T${hm}:00+09:00`
let withdrawalRows = [
  { account_id: 'a4', user_id: '1094420', display_name: '사냥꾼윤', requested_at: wdAt(-2, '15:20'), withdrawn_at: wdAt(5, '00:00'), source: 'game' },
  { account_id: 'w1', user_id: '1094502', display_name: '검사송', requested_at: wdAt(-6, '21:04'), withdrawn_at: wdAt(1, '00:00'), source: 'web' },
  { account_id: 'w2', user_id: '1093188', display_name: 'Guest_3301', requested_at: new Date(Date.now() - 12 * 60_000).toISOString(), withdrawn_at: new Date(Date.now() - 12 * 60_000).toISOString(), source: 'guest_inactive' },
  { account_id: 'w3', user_id: '1092877', display_name: null, requested_at: null, withdrawn_at: wdAt(3, '00:00'), source: null },
] as { account_id: string; user_id: string; display_name: string | null; requested_at: string | null; withdrawn_at: string; source: string | null }[]

type MockRemoteConfig = {
  key: string; value_json: Record<string, unknown>; enabled: boolean; requires_auth: boolean
  description: string | null; version: number; sort_order: number | null; updated_at: string
  field_meta: { path: string; description?: string | null }[] | null
}
// 차례는 서버처럼 등록한 순서대로 붙어 있다. 'game' 은 필드 설명·차례(중첩 포함)가 있는 예, 나머지는 없는 예.
let remoteConfigRows: MockRemoteConfig[] = [
  {
    key: 'game', value_json: { stamina: { max: 120, regen_seconds: 300 }, notice_url: 'https://example.com/notice' }, enabled: true, requires_auth: false, description: '스태미나·공지 주소 등 게임 전반', version: 3, sort_order: 1, updated_at: '2026-11-20T10:00:00+09:00',
    field_meta: [
      { path: 'notice_url', description: '공지 페이지 주소' },
      { path: 'stamina', description: '스태미나 회복 규칙' },
      { path: 'stamina.max', description: '최대 스태미나' },
      { path: 'stamina.regen_seconds', description: '1 회복에 걸리는 초' },
    ],
  },
  { key: 'event_winter', value_json: { starts_at: '2026-12-20', reward_gem: 300 }, enabled: true, requires_auth: false, description: '겨울 이벤트 기간과 보상', version: 1, sort_order: 2, updated_at: '2026-11-25T15:00:00+09:00', field_meta: null },
  { key: 'shop', value_json: { discount_rate: 0.1, featured: ['gem_pack_1'] }, enabled: true, requires_auth: true, description: null, version: 2, sort_order: 3, updated_at: '2026-11-22T11:00:00+09:00', field_meta: null },
  { key: 'ads', value_json: { interstitial_cooldown_seconds: 180 }, enabled: false, requires_auth: false, description: '광고 노출 간격', version: 1, sort_order: 4, updated_at: '2026-11-18T09:00:00+09:00', field_meta: null },
]

// 원격 설정의 테스트 플레이어 값 — 'game' 키의 공지 주소만 QA 주소로 덮는다.
let remoteConfigOperatorValues: Record<string, { value_json: Record<string, unknown>; updated_at: string; updated_by: string | null }> = {
  game: { value_json: { notice_url: 'https://example.com/notice-qa' }, updated_at: addDays(kstToday(), -2) + 'T11:00:00+09:00', updated_by: MOCK_EMAIL },
}

// ── 요청 제한 ── 켜 둔 상태로, 제한 중인 계정 하나(가짜 플레이어 Guest_7712)와 로그인 전 IP 하나를 보인다.
let requestLimitSettings = {
  enabled: true, window_seconds: 10, max_requests: 100, block_minutes: 10,
  updated_at: null as string | null, updated_by: null as string | null,
}
let requestLimitBlocks = (() => {
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  return [
    { key: 'a3', account_id: 'a3', ip: null, display_name: 'Guest_7712', hits: 101, blocked_at: at(3), blocked_until: at(-7) },
    { key: 'a8', account_id: 'a8', ip: null, display_name: '마법사이', hits: 101, blocked_at: at(6), blocked_until: at(-4) },
  ]
})()

// ── 게임 시간대 ── 화면에서 바꿔 볼 수 있게 메모리에만 둔다(새로고침하면 처음 값).
let gameSettings = {
  time_zone: 'Asia/Seoul', default_language: 'ko', withdrawal_delay_days: 7,
  guest_inactive_days: 365, web_withdrawal: true, playnanoo: false, updated_at: null as string | null, updated_by: null as string | null,
  example_deadline: addDays(kstToday(), 8) + 'T00:00:00+09:00',
}

// ── 동시접속자 ──
const SLOT = 5 * 60_000

/** 5분 칸 하나의 접속자. 칸 시작 시각에서만 나온다. */
function ccuAt(slotStart: number): number {
  const h = new Date(slotStart + 9 * 3600_000).getUTCHours() + new Date(slotStart).getUTCMinutes() / 60
  return Math.max(0, Math.round(45 + 35 * Math.cos(((h - 21) * Math.PI) / 12) + (hash(`ccu:${slotStart}`) - 0.5) * 12))
}

/** 합이 total 이 되게 비율대로 나눈다(남는 1명은 첫 칸으로). */
function split(total: number, parts: [string, number][]): Record<string, number> {
  const out: Record<string, number> = {}
  let left = total
  parts.forEach(([k, ratio], i) => {
    const v = i === parts.length - 1 ? left : Math.floor(total * ratio)
    out[k] = v
    left -= v
  })
  return out
}

function ccuStats(hours: number) {
  const bucketMin = hours <= 24 ? 5 : hours <= 24 * 7 ? 60 : hours <= 24 * 90 ? 240 : 1440
  const bucket = bucketMin * 60_000
  const nowSlot = Math.floor(Date.now() / SLOT) * SLOT
  const from = nowSlot - hours * 3600_000
  const series: { at: string; total: number }[] = []
  let peak = { at: new Date(nowSlot).toISOString(), total: -1 }
  for (let b = Math.floor(from / bucket) * bucket; b <= nowSlot; b += bucket) {
    let best = -1
    for (let s = Math.max(b, from); s < b + bucket && s <= nowSlot; s += SLOT) {
      const v = ccuAt(s)
      if (v > best) best = v
      if (v > peak.total) peak = { at: new Date(s).toISOString(), total: v }
    }
    if (best >= 0) series.push({ at: new Date(b).toISOString(), total: best })
  }
  const total = ccuAt(nowSlot)
  return {
    now: {
      total,
      by_server: split(total, [['GLOBAL', 0.66], ['KR', 0.34]]),
      by_platform: split(total, [['android', 0.64], ['ios', 0.34], ['windows', 0.02]]),
    },
    bucket_minutes: bucketMin,
    series,
    peak,
    first_at: series[0]?.at ?? null,
  }
}

// ── 서버 상태 ── 끝난 시간마다 값이 하나씩. 접속자에 비례하는 몫(게임이 주기적으로 묻는 것)과 늘 비슷한 몫(운영 콘솔·
// 자동 작업)을 더한다. 긴 기간의 점은 그 구간 시간 값의 합, 동시접속자는 같은 구간 5분 값의 최고치(동시접속자 화면과 같은 값).
const HOUR = 3600_000
// [기능, 접속자 1명당 시간당 건수, 늘 나오는 건수, 한 건 응답 크기(바이트) — null 은 크기를 모르는 것]
// 전송량은 건수 × 크기라 기간과 무관하게 같다.
// 실제와 같게 플레이어 요청만 — 운영 콘솔은 서버 함수 호출로만 잡힌다. 마지막 값은 본문 크기(null = 모름)이고 머리글은 따로 더한다.
const MOCK_REQUEST_RATES: [string, number, number, number | null][] = [
  ['원격 설정', 34, 0, 190], ['접속 관리', 33, 0, 60], ['매치 로비', 25, 0, 120], ['세이브', 3, 0, 2400], ['우편', 2, 1, 900],
  ['채팅', 2, 0, 1500], ['리더보드', 1.5, 1, null], ['서버 설정', 0, 14, 80],
]
/** 응답 한 건의 머리글 — install.sql 의 ts_usage_header_bytes 와 같은 값. */
const MOCK_HEADER_BYTES = 1000
const MOCK_FUNCTION_RATES: [string, number, number, number | null][] = [
  ['운영 콘솔', 0, 8, 4000], ['고객센터', 0.3, 1, 2200], ['푸시', 0.4, 0, 40], ['결제', 0.2, 0, 300], ['탈퇴', 0, 2, 60],
]

/**
 * 월간 활성 사용자 — 이번 달 날마다 처음 들어온 계정 수의 합 = 이번 달 값(규칙 2). 1일은 그날 접속자 전부,
 * 그 뒤로는 신규 + 이번 달 아직 안 왔던 재방문 일부(날이 갈수록 준다).
 */
function mockMau() {
  const today = kstToday()
  const monthStart = `${today.slice(0, 8)}01`
  const this_month: { day: string; users: number }[] = []
  for (let d = monthStart, i = 0; d <= today; d = addDays(d, 1), i++) {
    const s = dayStats(d)
    this_month.push({ day: d, users: i === 0 ? s.total : Math.round(s.new + s.returning * 0.45 * Math.pow(0.8, i)) })
  }
  const months: { month: string; users: number }[] = []
  for (let k = 11; k >= 1; k--) {
    const m = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - k, 1)).toISOString().slice(0, 10)
    months.push({ month: m, users: Math.round(620 - k * 18 + hash(`mau:${m}`) * 140) })
  }
  months.push({ month: monthStart, users: this_month.reduce((a, d) => a + d.users, 0) })
  return { current: monthStart, months, this_month }
}

/** 저장 용량 날별 기록 120일 — DB 는 천천히 늘고 파일(문의 첨부 그림)은 가끔 늘어난다. */
function mockSizes() {
  const today = kstToday()
  const series = Array.from({ length: 120 }, (_, i) => {
    const day = addDays(today, i - 119)
    return { day, db: Math.round(52e6 + i * 0.18e6 + hash(`db:${day}`) * 0.4e6), storage: Math.round(8e6 + Math.floor(i / 9) * 0.9e6) }
  })
  const last = series[series.length - 1]!
  return { series, db: last.db, storage: last.storage }
}

function mockHourCalls(h: number, kind: string, feature: string, perPlayer: number, base: number): number {
  return Math.round(perPlayer * ccuAt(h) + base + hash(`uh:${kind}:${feature}:${h}`) * (base + perPlayer * 3))
}

/** 하루 묶음은 한국 자정(게임 시간대)으로 자른다 — 서버가 게임 시간대 날짜로 묶는 것과 같게. */
function usageBucketStart(h: number, bucketMin: number): number {
  if (bucketMin < 1440) return Math.floor(h / (bucketMin * 60_000)) * bucketMin * 60_000
  return Math.floor((h + 9 * HOUR) / (24 * HOUR)) * 24 * HOUR - 9 * HOUR
}

function usageStats(hours: number) {
  const bucketMin = hours <= 24 ? 60 : hours <= 24 * 7 ? 360 : 1440
  // 서버와 같게 끝난 시간까지만 — 매시 10분 전에는 직전 시간도 뺀다.
  const lastHour = Math.floor((Date.now() - 10 * 60_000) / HOUR) * HOUR - HOUR
  const firstHour = Math.floor((Date.now() - hours * HOUR) / HOUR) * HOUR + HOUR
  const calls = new Map<string, {
    kind: string; feature: string; unsized: number; byAt: Map<number, { calls: number; bytes: number; unsized: number }>
  }>()
  let lastHourRequests = 0
  for (let h = firstHour; h <= lastHour; h += HOUR) {
    const b = usageBucketStart(h, bucketMin)
    for (const [kind, rates] of [['request', MOCK_REQUEST_RATES], ['function', MOCK_FUNCTION_RATES]] as const) {
      for (const [feature, perPlayer, base, size] of rates) {
        const key = `${kind}:${feature}`
        const f = calls.get(key) ?? { kind, feature, unsized: 0, byAt: new Map<number, { calls: number; bytes: number; unsized: number }>() }
        const c = mockHourCalls(h, kind, feature, perPlayer, base)
        const cur = f.byAt.get(b) ?? { calls: 0, bytes: 0, unsized: 0 }
        f.byAt.set(b, { calls: cur.calls + c, bytes: cur.bytes + c * (MOCK_HEADER_BYTES + (size ?? 0)), unsized: cur.unsized + (size === null ? c : 0) })
        if (size === null) f.unsized += c
        if (kind === 'request' && h === lastHour) lastHourRequests += c
        calls.set(key, f)
      }
    }
  }
  const at = (ms: number) => new Date(ms).toISOString()
  const features = [...calls.values()].map((f) => {
    const series = [...f.byAt.entries()].sort((a, b) => a[0] - b[0])
      .map(([b, v]) => ({ at: at(b), calls: v.calls, bytes: v.bytes, unsized: v.unsized }))
    return {
      kind: f.kind, feature: f.feature, unsized: f.unsized,
      calls: series.reduce((a, p) => a + p.calls, 0), bytes: series.reduce((a, p) => a + p.bytes, 0), series,
    }
  }).sort((a, b) => a.kind.localeCompare(b.kind) || b.calls - a.calls)
  // 요청 수가 온전하지 않을 수 있는 시간 둘 — 어느 기간에서 봐도 같은 시각이다.
  const gapByAt = new Map<number, Set<string>>()
  for (const [h, reason] of [[lastHour - 5 * HOUR, '드물게 쓰인 요청 기록이 밀려남'], [lastHour - 50 * HOUR, '서버 통계가 초기화됨']] as const) {
    if (h < firstHour) continue
    const b = usageBucketStart(h, bucketMin)
    gapByAt.set(b, (gapByAt.get(b) ?? new Set<string>()).add(reason))
  }
  const gaps = [...gapByAt.entries()].sort((a, b) => a[0] - b[0]).map(([b, r]) => ({ at: new Date(b).toISOString(), reasons: [...r] }))
  // 기록은 1년보다 오래전부터 쌓인 것으로 둔다 — 어느 기간에도 "기록은 ~부터" 안내가 뜨지 않게.
  const recordedFrom = at(Math.floor((Date.now() - 400 * 24 * HOUR) / HOUR) * HOUR)
  const lastRun = Math.floor(Date.now() / HOUR) * HOUR + 5 * 60_000
  const runAt = lastRun > Date.now() ? lastRun - HOUR : lastRun
  return {
    bucket_minutes: bucketMin,
    features,
    gaps,
    calls_first_at: recordedFrom,
    mau: mockMau(),
    sizes: mockSizes(),
    sync: { last_run_at: at(runAt), finished_at: at(runAt + 400), ok: true, ok_at: at(runAt + 400), message: `요청 ${lastHourRequests}건` },
  }
}

// ── 구매 내역 ── 표시 종류(원화·외화·시험·무료·환불·가격 없음)가 한 화면에 다 보이게 고른 표본. 통계 숫자와는 따로 논다.
function purchaseRows() {
  const at = (daysAgo: number, hm: string) => `${addDays(kstToday(), -daysAgo)}T${hm}:00+09:00`
  const row = (id: number, o: Partial<Record<string, unknown>>) => ({
    id: String(id), account_id: `a${id}`, user_id: `10${id}482913`, product_id: 'gem_pack_1', order_id: `GPA.33${id}-1234-5678`,
    package_name: 'com.truesoft.mock', store: 'google_play', price_amount: 5500_000000, price_currency: 'KRW', price_amount_krw: 5500,
    verified_at: at(0, '10:12'), refunded_at: null, is_test: false, is_free: false, ...o,
  })
  return [
    row(9, {}),
    row(8, { store: 'apple_app_store', product_id: 'gem_pack_3', order_id: '2000000812345678', price_amount: 9_990000, price_currency: 'USD', price_amount_krw: 14280, verified_at: at(0, '09:41') }),
    row(7, { is_test: true, verified_at: at(1, '18:05') }),
    row(6, { product_id: 'starter_pack', is_free: true, verified_at: at(1, '13:20') }),
    row(5, { product_id: 'gem_pack_2', price_amount: 11000_000000, price_amount_krw: 11000, refunded_at: at(0, '08:30'), verified_at: at(2, '21:47') }),
    // 탈퇴로 계정이 사라진 결제 — 유저 ID 만 남는다.
    row(3, { account_id: null, user_id: '109876543210987654321', product_id: 'gem_pack_1', verified_at: at(3, '11:30') }),
    row(4, { store: 'apple_app_store', order_id: '2000000798765432', price_amount: null, price_currency: null, price_amount_krw: null, is_test: null, verified_at: at(40, '11:02') }),
  ]
}

// ── 플레이어 ── 구매 내역 표본(a4~a9)과 같은 사람이다 — 누적 결제액은 그 표본에서 매출로 세는 결제만 더한 값(규칙 4).
// 화면 종류가 다 보이게 고른다: 게스트, 차단(기한·영구), 탈퇴 예약, 가입 플랫폼과 최근 플랫폼이 다른 계정.
// 탈퇴 예약 계정은 실제 서버처럼 목록에서 빠진다 — 구매 내역에서 눌러 들어간다.
const PLAYERS = (() => {
  const at = (daysAgo: number, hm: string) => `${addDays(kstToday(), -daysAgo)}T${hm}:00+09:00`
  const p = (account_id: string, display_name: string | null, o: Partial<{
    is_guest: boolean; platform: string; signup_platform: string; country_code: string; total_paid_krw: number
    refund_count: number; refund_krw: number; created: number; active: string; server_code: string
    withdrawn_at: string | null; banned_until: string | null; ban_message: string | null
  }>) => ({
    account_id, display_name, is_guest: false, platform: 'android', signup_platform: 'android', country_code: 'KR',
    total_paid_krw: 0, refund_count: 0, refund_krw: 0, created: 30, active: at(0, '09:00'), server_code: 'GLOBAL',
    withdrawn_at: null as string | null, banned_until: null as string | null, ban_message: null as string | null, ...o,
  })
  return [
    p('a9', '용사김', { total_paid_krw: 5500, created: 62, active: at(0, '10:12') }),
    p('b0c7e1d2-0000-4000-8000-000000000042', null, { created: 12, active: at(0, '08:40') }),
    p('a8', '마법사이', { platform: 'ios', signup_platform: 'ios', country_code: 'US', total_paid_krw: 14280, created: 41, active: at(1, '21:40') }),
    // 아이폰으로 가입했다가 안드로이드로 옮긴 계정 — 가입 플랫폼과 최근 플랫폼이 다르게 보인다.
    p('a7', '궁수박', { signup_platform: 'ios', created: 120, active: at(3, '08:05'), server_code: 'KR' }),
    p('a6', '도적최', { created: 15, active: at(2, '13:20'),
      banned_until: at(-7, '00:00'), ban_message: '욕설 반복으로 7일 동안 이용이 제한되었습니다.' }),
    p('a5', '성기사정', { country_code: 'JP', refund_count: 1, refund_krw: 11000, created: 9, active: at(2, '22:10') }),
    p('a4', '사냥꾼윤', { platform: 'ios', signup_platform: 'ios', created: 200, active: at(5, '11:02'), withdrawn_at: at(-5, '00:00') }),
    // 탈퇴 신청 탭의 나머지 계정 — 상세를 열 수 있게. 삭제 예정 시각은 탈퇴 신청 목록과 같은 값.
    p('w1', '검사송', { created: 90, active: at(6, '20:30'), withdrawn_at: withdrawalRows.find((r) => r.account_id === 'w1')!.withdrawn_at }),
    p('w2', 'Guest_3301', { is_guest: true, created: 400, active: at(366, '10:00'), withdrawn_at: withdrawalRows.find((r) => r.account_id === 'w2')!.withdrawn_at }),
    p('w3', null, { created: 33, active: at(4, '18:15'), withdrawn_at: withdrawalRows.find((r) => r.account_id === 'w3')!.withdrawn_at }),
    p('a3', 'Guest_7712', { is_guest: true, platform: 'windows', signup_platform: 'windows', country_code: 'KR', created: 2, active: at(0, '07:31') }),
    p('a2', '암살자한', { created: 70, active: at(20, '19:45'),
      banned_until: `${new Date().getFullYear() + 100}-01-01T00:00:00+09:00`, ban_message: '부정 결제가 확인되어 영구 이용 정지되었습니다.' }),
  ].map(({ created, active, ...r }) => ({ ...r, created_at: at(created, '12:00'), last_activity_at: active, last_sign_in_at: active }))
})()

const isBannedNow = (pl: (typeof PLAYERS)[number]) => !!pl.banned_until && Date.parse(pl.banned_until) > Date.now()

function playerList(p: Record<string, unknown>) {
  const search = String(p['search'] ?? '').trim()
  const rows = PLAYERS
    .filter((pl) => !pl.withdrawn_at && (!search || (pl.display_name ?? '').includes(search) || pl.account_id.startsWith(search)) && (!p['bannedOnly'] || isBannedNow(pl)))
    .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at))
    .map(({ account_id, display_name, is_guest, platform, country_code, total_paid_krw, created_at, last_activity_at }) =>
      ({ account_id, display_name, is_guest, platform, country_code, total_paid_krw, created_at, last_activity_at }))
  return { rows, total: rows.length, pageSize: 20 }
}

// ── 대전 기록 ── 플레이어마다 고정된 판 기록. 요약은 이 기록을 게임 코드·상태별로 묶은 값이다(규칙 2).
// 상태가 다 보이게 섞는다: 확인됨·상대 미신고·상대 없음(혼자 하는 판)·무효, 지워진 상대 하나.
// pvp_1v1 은 매치 기록 화면의 게임 코드와 같다.
type MockMatch = {
  session_id: string; game_code: string; is_win: boolean; score: number; status: 'verified' | 'pending' | 'solo' | 'mismatch'
  opponent_account_id: string | null; opponent_exists: boolean; opponent_name: string | null
  reported_at: string; resolved_at: string | null
}

function matchesOf(accountId: string): MockMatch[] {
  const others = PLAYERS.filter((x) => x.account_id !== accountId && !x.withdrawn_at)
  const count = 6 + Math.floor(hash(`mr:${accountId}`) * 20)
  return Array.from({ length: count }, (_, i) => {
    const h = hash(`mr:${accountId}:${i}`)
    const solo = i % 5 === 4
    const status: MockMatch['status'] = solo ? 'solo' : i === 0 ? 'pending' : i === 3 ? 'mismatch' : 'verified'
    const is_win = h > 0.45
    const opp = solo ? null : i === 2 ? null : others[i % others.length]!
    const reported_at = `${addDays(kstToday(), -i)}T${String(9 + (i % 12)).padStart(2, '0')}:${String(Math.floor(h * 60)).padStart(2, '0')}:00+09:00`
    return {
      session_id: `${accountId}-m${i}`, game_code: solo ? 'stage_clear' : 'pvp_1v1', is_win, score: Math.round(800 + h * 1200), status,
      // i === 2 는 탈퇴로 지워진 상대 — 실제 서버도 계정은 없고 번호만 남는다.
      opponent_account_id: solo ? null : opp ? opp.account_id : 'a1',
      opponent_exists: !!opp, opponent_name: opp ? opp.display_name : '',
      reported_at, resolved_at: status === 'pending' ? null : reported_at,
    }
  })
}

function matchRecords(p: Record<string, unknown>) {
  const all = matchesOf(String(p['accountId'] ?? ''))
  const code = String(p['gameCode'] ?? '').trim()
  const groups = new Map<string, { game_code: string; status: string; wins: number; losses: number; max_score: number; min_score: number }>()
  for (const m of all) {
    const key = `${m.game_code}|${m.status}`
    const g = groups.get(key) ?? { game_code: m.game_code, status: m.status, wins: 0, losses: 0, max_score: m.score, min_score: m.score }
    if (m.is_win) g.wins++; else g.losses++
    g.max_score = Math.max(g.max_score, m.score); g.min_score = Math.min(g.min_score, m.score)
    groups.set(key, g)
  }
  const summary = [...groups.values()].sort((a, b) => a.game_code.localeCompare(b.game_code) || a.status.localeCompare(b.status))
  const filtered = code ? all.filter((m) => m.game_code === code) : all
  const pageSize = Number(p['pageSize'] ?? 20)
  const page = Math.max(1, Number(p['page'] ?? 1))
  return { summary, rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, pageSize }
}

function playerOf(p: Record<string, unknown>) {
  const pl = PLAYERS.find((x) => x.account_id === p['accountId'])
  if (!pl) throw new Error('player_not_found')
  return pl
}

// ── 자동 작업 ── 설치 SQL 에 등록된 이름·주기 그대로(시각은 UTC). 하나는 실패 상태를 보여 준다.
const CRON_SCHEDULES: [string, string][] = [
  ['run-mail-schedules', '* * * * *'], ['deliver-open-mail-batches', '* * * * *'], ['ts_leaderboard_rotate_due', '* * * * *'],
  ['ccu-snapshot', '*/5 * * * *'], ['usage-sync', '5 * * * *'], ['ts_match_lobby_cleanup', '*/5 * * * *'], ['withdrawal-cleanup', '0,30 * * * *'],
  ['withdrawal-overdue-check', '15 * * * *'], ['usage-sync-check', '15 * * * *'], ['ts_chat_cleanup', '17 * * * *'], ['cleanup-expired-mails', '0 3 * * *'],
  ['cleanup-user-data-logs', '0 3 * * *'], ['cleanup-cron-run-details', '40 3 * * *'], ['purchase-refund-sync-google', '0 4 * * *'],
  ['ts_friend_request_cleanup', '20 4 * * *'], ['purchase-price-sync', '30 4 * * *'], ['auth-config-sync', '15 5 * * 1'], ['auth-config-sync-check', '45 5 * * *'],
  ['push-send', '* * * * *'], ['push-outbox-cleanup', '50 3 * * *'],
  ['guest-inactive-sweep', '20 * * * *'], ['support-retention', '35 4 * * *'], ['support-retention-check', '35 5 * * *'],
]

/** 분·시 칸만 읽어 마지막 실행 시각과 하루 실행 횟수를 낸다(여기 쓰는 꼴만). */
function cronTimes(schedule: string, now: number): { last: number; prev: number; perDay: number } {
  const [min = '*', hour = '*', , , dow = '*'] = schedule.split(' ')
  const step = min === '*' ? 1 : min.startsWith('*/') ? Number(min.slice(2)) : 0
  if (step) {
    const last = Math.floor(now / (step * 60_000)) * step * 60_000
    return { last, prev: last - step * 60_000, perDay: 1440 / step }
  }
  const mins = min.split(',').map(Number)
  const hits: number[] = []
  const base = Math.floor(now / 60_000) * 60_000
  // 요일 칸이 있는 주간 작업은 두 번 찾으려면 2주를 거슬러 본다.
  for (let back = 0; hits.length < 2 && back < 15 * 1440; back++) {
    const t = new Date(base - back * 60_000)
    if (mins.includes(t.getUTCMinutes()) && (hour === '*' || Number(hour) === t.getUTCHours())
      && (dow === '*' || Number(dow) === t.getUTCDay())) hits.push(t.getTime())
  }
  const last = hits[0] ?? now
  const perDay = hour === '*' ? mins.length * 24 : dow === '*' ? 1 : now - last < 86_400_000 ? 1 : 0
  return { last, prev: hits[1] ?? now, perDay }
}

function cronJobs() {
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  return CRON_SCHEDULES.map(([jobname, schedule]) => {
    const { last, prev, perDay } = cronTimes(schedule, now)
    const failed = jobname === 'withdrawal-overdue-check'
    const message = 'ERROR:  withdrawal_overdue: 탈퇴 유예가 2시간 넘게 지났는데 지워지지 않은 계정 1개 — withdrawal-sweep 배포·로그를 확인하세요'
    return {
      jobname, schedule, active: true,
      last_start: iso(last), last_end: iso(last + 400),
      last_status: failed ? 'failed' : 'succeeded', last_message: failed ? message : '1 row',
      last_success: iso(failed ? prev : last),
      runs_24h: perDay, failures_24h: failed ? 1 : 0, last_failure_message: failed ? message : null,
    }
  })
}

const playerNameOf = (id: string | null | undefined) => PLAYERS.find((pl) => pl.account_id === id)?.display_name ?? null

// ── 플레이어 신고·차단 ── 신고 목록·신고받은 플레이어별 모음·플레이어 상세 요약이 이 배열 하나에서 나온다(규칙 4).
// 사유는 게임이 정한 짧은 코드다. 40일 전 신고는 30일 모음에는 안 들고 90일 모음에만 든다.
type MockReport = {
  id: string; created_at: string; status: 'open' | 'resolved' | 'dismissed'; reasons: string[]; memo: string | null
  chat_message_id: number | null; chat_content: string | null
  target_account_id: string; target_user_id: string; reporter_account_id: string; reporter_user_id: string
  handled_at: string | null; handled_by: string | null; handled_note: string | null
}
const playerReports: MockReport[] = (() => {
  const at = (daysAgo: number, hm: string) => `${addDays(kstToday(), -daysAgo)}T${hm}:00+09:00`
  const uid = (acc: string) => `10${acc.charCodeAt(0)}${acc.slice(-1)}4471`
  const r = (n: number, target: string, reporter: string, reasons: string[], daysAgo: number, hm: string, o: Partial<MockReport> = {}): MockReport => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, created_at: at(daysAgo, hm), status: 'open', reasons, memo: null,
    chat_message_id: null, chat_content: null, target_account_id: target, target_user_id: uid(target),
    reporter_account_id: reporter, reporter_user_id: uid(reporter), handled_at: null, handled_by: null, handled_note: null, ...o,
  })
  const done = (status: 'resolved' | 'dismissed', daysAgo: number, note: string | null): Partial<MockReport> =>
    ({ status, handled_at: at(daysAgo, '15:00'), handled_by: MOCK_EMAIL, handled_note: note })
  return [
    r(1, 'a6', 'a9', ['abuse'], 0, '10:20', { chat_message_id: 31, chat_content: '너 진짜 못한다 그만해라', memo: '파티 채팅에서 계속 욕을 합니다.' }),
    r(2, 'a6', 'a8', ['abuse', 'spam'], 0, '09:05', { chat_message_id: 32, chat_content: '같은 말 반복 반복 반복' }),
    r(3, 'a6', 'a7', ['abuse'], 1, '22:40', { memo: '대전 끝나고 귓속말로 욕했어요.' }),
    r(4, 'a6', 'a9', ['spam'], 3, '13:00', done('resolved', 2, '채팅 3일 금지')),
    r(5, 'a3', 'a9', ['nickname', 'team_kill'], 1, '18:10'),
    r(6, 'a3', 'a8', ['nickname', 'abuse'], 4, '11:00'),
    r(7, 'a8', 'a6', ['cheating'], 2, '20:15', done('dismissed', 1, '기록 확인 결과 정상 플레이')),
    r(8, 'a5', 'a7', ['spam'], 6, '08:30', done('resolved', 5, null)),
    r(9, 'a9', 'a2', ['cheating'], 40, '19:45', done('dismissed', 39, null)),
  ]
})()
/** 차단 — [차단한 사람, 차단당한 사람]. 플레이어 상세의 차단한·차단당한 수만 쓴다. */
const playerBlocks: [string, string][] = [['a9', 'a6'], ['a8', 'a6'], ['a7', 'a6'], ['a9', 'a3'], ['a6', 'a9']]

const reportView = (x: MockReport) => ({
  ...x, target_display_name: playerNameOf(x.target_account_id) ?? '', reporter_display_name: playerNameOf(x.reporter_account_id) ?? '',
})
/** 사유 이름 — spam·nickname 은 이름 없이 둬 기본 이름을, team_kill 은 기본 이름도 없어 「이름 없음」을, scam 은 받은 신고 0건을 보인다. */
const reasonLabels = new Map<string, string>([['abuse', '욕설'], ['cheating', '부정 행위'], ['scam', '사기']])
function countReasons(rows: MockReport[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of rows) for (const reason of x.reasons) out[reason] = (out[reason] ?? 0) + 1
  return out
}

function purchaseList(p: Record<string, unknown>) {
  let rows = purchaseRows().map((r) => ({ ...r, display_name: playerNameOf(r.account_id as string | null) }))
  if (p['accountId']) rows = rows.filter((r) => r.account_id === p['accountId'])
  const search = String(p['search'] ?? '').trim().toLowerCase()
  if (search) rows = rows.filter((r) => [r.product_id, r.user_id, r.order_id, r.display_name, r.account_id].some((v) => String(v ?? '').toLowerCase().includes(search)))
  if (p['refundedOnly']) rows = rows.filter((r) => r.refunded_at)
  if (p['test'] === 'only') rows = rows.filter((r) => r.is_test === true)
  else if (p['test'] === 'exclude') rows = rows.filter((r) => r.is_test !== true)
  if (p['order'] === 'asc') rows = [...rows].reverse()
  if (p['all']) return { rows, total: rows.length, pageSize: rows.length, truncated: false }
  // 쪽을 실제로 나눠 돌려준다 — 표 바닥 줄의 쪽 넘김을 가짜 데이터로도 눌러 볼 수 있게.
  const pageSize = Number(p['pageSize'] ?? 4)
  const page = Math.max(1, Number(p['page'] ?? 1))
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, pageSize, truncated: false }
}

// ── 고객센터 ──
// 첨부 그림 자리 — 서버에서는 서명 URL 이 온다. 색 칸 하나로 모양만 본다.
const mockShot = (hex: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="568"><rect width="320" height="568" fill="${hex}"/><text x="24" y="60" font-size="28" fill="#fff">스크린샷</text></svg>`)}`

let supportCategories = [
  { id: 1, name: '결제', localized: { en: 'Payment' } as Record<string, string>, sort_order: 1, is_active: true },
  { id: 2, name: '계정', localized: { en: 'Account' } as Record<string, string>, sort_order: 2, is_active: true },
  { id: 3, name: '버그 신고', localized: { en: 'Bug report' } as Record<string, string>, sort_order: 3, is_active: true },
  { id: 4, name: '기타', localized: { en: 'Other' } as Record<string, string>, sort_order: 4, is_active: true },
]

type MockSupportMessage = { id: number; sender: 'player' | 'admin'; body: string; attachments: string[]; admin_email: string | null; created_at: string }
type MockSupportTicket = {
  id: string; account_id: string | null; user_id: string; display_name: string | null; category_id: number
  status: 'open' | 'answered' | 'closed'; was_banned: boolean; meta: Record<string, string>
  created_at: string; last_message_at: string; messages: MockSupportMessage[]
}

let supportTickets: MockSupportTicket[] = (() => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const t = (
    id: string, account: string, name: string, cat: number, status: MockSupportTicket['status'], banned: boolean,
    meta: Record<string, string>, msgs: Array<[MockSupportMessage['sender'], string, string[], number]>,
  ): MockSupportTicket => {
    const messages = msgs.map(([sender, body, attachments, min], i) => ({
      id: i + 1, sender, body, attachments, admin_email: sender === 'admin' ? MOCK_EMAIL : null, created_at: ago(min),
    }))
    return {
      id, account_id: account, user_id: `10${account.slice(1)}4471`, display_name: name, category_id: cat, status, was_banned: banned, meta,
      created_at: messages[0]!.created_at, last_message_at: messages[messages.length - 1]!.created_at, messages,
    }
  }
  return [
    t('6f1c2a90-0000-4000-8000-000000000001', 'a9', '용사김', 1, 'open', false,
      { platform: 'android', app_version: '1.4.2', os: 'Android 14', device: 'SM-S921N', language: 'ko' },
      [['player', '젬 1,200개 상품을 결제했는데 우편함에 들어오지 않았습니다. 영수증 첨부합니다.', ['a9/receipt.png'], 42]]),
    t('6f1c2a90-0000-4000-8000-000000000002', 'a3', 'Guest_7712', 2, 'open', true,
      { platform: 'ios', app_version: '1.4.2', os: 'iOS 18.1', device: 'iPhone15,2', language: 'ko' },
      [['player', '갑자기 계정이 정지됐다고 나옵니다. 부정 행위를 한 적이 없는데 확인 부탁드립니다.', [], 180]]),
    t('6f1c2a90-0000-4000-8000-000000000003', 'a8', '마법사이', 3, 'answered', false,
      { platform: 'android', app_version: '1.4.1', os: 'Android 13', device: 'Pixel 7', language: 'ko' },
      [['player', '보스 스테이지 7에서 화면이 멈춥니다.', ['a8/bug1.png', 'a8/bug2.png'], 1500],
       ['admin', '불편을 드려 죄송합니다. 다음 업데이트에서 고쳐질 예정입니다.', [], 1320]]),
    t('6f1c2a90-0000-4000-8000-000000000004', 'a7', '궁수박', 4, 'closed', false,
      { platform: 'ios', app_version: '1.4.0', os: 'iOS 17.6', device: 'iPhone13,2', language: 'en' },
      [['player', 'How can I change my nickname?', [], 4300],
       ['admin', 'You can change it in Settings > Profile.', [], 4200],
       ['player', 'Thanks!', [], 4100]]),
    // 탈퇴·전체 초기화로 계정이 지워진 문의 — 계정 칸이 비고 유저 ID 로만 남는다.
    { ...t('6f1c2a90-0000-4000-8000-000000000005', 'a0', '', 1, 'closed', false,
      { platform: 'android', app_version: '1.3.9', os: 'Android 12', device: 'SM-G991N', language: 'ko' },
      [['player', '환불 요청드립니다.', [], 9000], ['admin', '스토어에서 환불을 진행해 주세요.', [], 8900]]),
      account_id: null, user_id: '109876543210987654321', display_name: null },
  ]
})()

// ── 개인정보처리방침·이용약관 ── 방침은 지난 버전·시행 중·시행 예정·작성 중이 하나씩, 약관은 버전이 없다(빈 화면 확인용).
type MockLegal = {
  id: number; kind: 'privacy' | 'terms'; version: number; effective_date: string; body: string
  localized: Record<string, string>; published_at: string | null; updated_at: string | null; updated_by: string | null
}
const LEGAL_BODY = (v: number) => `# 개인정보처리방침\n\n마왕은 힘들어(이하 "게임")는 플레이어의 개인정보를 소중히 다룹니다. 이 문서는 버전 ${v}입니다.\n\n## 1. 수집하는 항목\n\n| 항목 | 목적 | 보관 기간 |\n|---|---|---|\n| 기기 식별자 | 게스트 계정 복구 | 탈퇴 시까지 |\n| 결제 기록 | 결제·환불 처리 | 관계 법령에 따른 기간 |\n\n## 2. 문의\n\n- 고객센터: [바로 가기](https://example.com/support)\n- 메일: privacy@example.com\n\n## 3. 이용 목적\n\n1. 계정 관리\n\n앞 항목의 설명 문단.\n\n2. 결제 처리\n3. 문의 응대\n\n2026. 11. 24 시행\n\n[https://a.example](https://b.example)\n\n**이 방침은 시행일부터 적용됩니다.**`
let legalDocs: MockLegal[] = [
  { id: 1, kind: 'privacy', version: 1, effective_date: addDays(kstToday(), -120), body: LEGAL_BODY(1), localized: {}, published_at: addDays(kstToday(), -125) + 'T03:00:00Z', updated_at: addDays(kstToday(), -125) + 'T03:00:00Z', updated_by: MOCK_EMAIL },
  { id: 2, kind: 'privacy', version: 2, effective_date: addDays(kstToday(), -30), body: LEGAL_BODY(2), localized: { en: '# Privacy Policy\n\nThis is version 2.' }, published_at: addDays(kstToday(), -37) + 'T03:00:00Z', updated_at: addDays(kstToday(), -37) + 'T03:00:00Z', updated_by: MOCK_EMAIL },
  { id: 3, kind: 'privacy', version: 3, effective_date: addDays(kstToday(), 7), body: LEGAL_BODY(3), localized: {}, published_at: addDays(kstToday(), -1) + 'T03:00:00Z', updated_at: addDays(kstToday(), -1) + 'T03:00:00Z', updated_by: MOCK_EMAIL },
  { id: 4, kind: 'privacy', version: 4, effective_date: addDays(kstToday(), 30), body: LEGAL_BODY(4), localized: {}, published_at: null, updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL },
]
const legalRows = (kind: string) => legalDocs.filter((d) => d.kind === kind).sort((a, b) => b.version - a.version)
  .map((d) => ({ ...d, localized: { ...d.localized }, in_force: !!d.published_at && d.effective_date <= kstToday() }))

type MockFaq = {
  id: number; category_id: number | null; question: string; answer: string
  localized: Record<string, { question?: string; answer?: string }>; sort_order: number; is_active: boolean
}
let supportFaqs: MockFaq[] = [
  { id: 1, category_id: 1, question: '결제했는데 아이템이 안 들어왔어요.', answer: '결제 후 우편함으로 지급됩니다. 앱을 다시 켜면 들어오지 않은 결제를 다시 확인합니다.\n그래도 없으면 영수증을 붙여 문의해 주세요.', localized: { en: { question: 'I paid but did not get my item.', answer: 'Items are delivered to your mailbox. Restart the app to retry pending purchases.' } }, sort_order: 1, is_active: true },
  { id: 2, category_id: 2, question: '기기를 바꾸면 진행이 이어지나요?', answer: '구글·애플 계정을 연동해 두면 새 기기에서 같은 계정으로 로그인해 이어 할 수 있습니다.', localized: {}, sort_order: 2, is_active: true },
  { id: 3, category_id: null, question: '닉네임은 어떻게 바꾸나요?', answer: '설정 > 프로필에서 바꿀 수 있습니다.', localized: { en: { question: 'How do I change my nickname?', answer: 'Go to Settings > Profile.' } }, sort_order: 3, is_active: false },
]

const SHOT_COLOR: Record<string, string> = { 'a9/receipt.png': '#2563eb', 'a8/bug1.png': '#7c3aed', 'a8/bug2.png': '#0f766e' }

// ── 푸시 알림 ── 상황 넷(설치 SQL 기본 문구 그대로)과 최근 7일 결과.
type MockPushTrigger = { code: string; off_count: number; title: string; body: string; localized: Record<string, { title?: string; body?: string }>; updated_at: string | null; updated_by: string | null }
let pushTriggers: MockPushTrigger[] = [
  { code: 'mail', off_count: 212, title: '새 우편', body: '{title}', localized: { en: { title: 'New mail', body: '{title}' } }, updated_at: null, updated_by: null },
  { code: 'support_reply', off_count: 35, title: '문의 답변', body: '문의하신 내용에 답변이 도착했습니다.', localized: { en: { title: 'Support', body: 'You have a reply to your inquiry.' } }, updated_at: null, updated_by: null },
  { code: 'friend_request', off_count: 148, title: '친구 요청', body: '{name}님이 친구 요청을 보냈습니다.', localized: { en: { title: 'Friend request', body: '{name} sent you a friend request.' } }, updated_at: null, updated_by: null },
  { code: 'lobby_invite', off_count: 97, title: '초대', body: '{name}님이 함께하자고 초대했습니다.', localized: { en: { title: 'Invitation', body: '{name} invited you to play.' } }, updated_at: null, updated_by: null },
]
let pushAd = { title_prefix: '(광고)', footer: '수신 거부: 게임 설정 › 알림', localized: { en: { title_prefix: '[Ad]', footer: 'Unsubscribe: Settings › Notifications' } } as Record<string, { title_prefix?: string; footer?: string }>, updated_at: null as string | null, updated_by: null as string | null }

function supportRow(t: MockSupportTicket) {
  const cat = supportCategories.find((c) => c.id === t.category_id)
  return {
    id: t.id, account_id: t.account_id, user_id: t.user_id, display_name: t.display_name, category: cat?.name ?? null,
    status: t.status, was_banned: t.was_banned, preview: t.messages[0]?.body.slice(0, 80) ?? null,
    created_at: t.created_at, last_message_at: t.last_message_at,
  }
}

type Handler = (target: ProjectTarget, params: Record<string, unknown>) => unknown

// 콘솔 코드에는 프로젝트 이름 기본값이 없다 — 실제로는 각 DB 의 프로젝트 정보가 정한다.
// 이름이 없는 프로젝트(standby)는 대기 중 — "새 프로젝트 만들기"로 꺼내면 이름이 생긴다. 새로고침하면 다시 대기로 돌아간다.
const MOCK_PROJECT_NAME: Record<ProjectTarget, string> = { defencer: '마왕은 힘들어', devilslayer: '데빌 슬레이어' }
// 데이터 필드 목록 — 메모리에만 둔다(새로고침하면 처음 값). description 은 필드 설명(게시 없이 바로 저장).
type MockUserDataCol = {
  column_name: string; data_type: string; is_nullable: string; column_default: string | null
  field_type?: string | null; description: string | null
}
const userDataCols: MockUserDataCol[] = [
  { column_name: 'gold', data_type: 'bigint', is_nullable: 'NO', column_default: '0', description: '보유 골드' },
  { column_name: 'level', data_type: 'integer', is_nullable: 'NO', column_default: '1', description: '플레이어 레벨' },
  // field_type: 운영 콘솔에서 정한 리스트·딕셔너리 타입(열거형·클래스는 이름 없이 enum·class). inventory 는 타입을 안 정한
  // 옛 묶음 데이터 필드, crops 는 열거형 이름을 적던 때의 옛 값(화면은 열거형으로 읽는다).
  { column_name: 'inventory', data_type: 'jsonb', is_nullable: 'YES', column_default: null, field_type: null, description: null },
  { column_name: 'potions', data_type: 'jsonb', is_nullable: 'YES', column_default: null, field_type: 'AutoDict<enum, int>', description: '물약 종류별 보유 개수' },
  { column_name: 'stage_clears', data_type: 'jsonb', is_nullable: 'YES', column_default: null, field_type: 'AutoList<int>', description: null },
  { column_name: 'heroes', data_type: 'jsonb', is_nullable: 'YES', column_default: null, field_type: 'AutoList<class>', description: '보유 영웅 목록. 영웅마다 레벨·장비·스킬 상태를 함께 저장합니다.' },
  { column_name: 'crops', data_type: 'jsonb', is_nullable: 'YES', column_default: null, field_type: 'AutoDict<Game.CropName, int>', description: null },
]
/** 서버 ts_admin_user_data_set_description 과 같은 규칙 — 한 줄·글자 수·타입 줄(@type ) 흉내 금지. 빈 값은 지우기라 통과. */
const fieldDescriptionOk = (d: string) => d.length <= DATA_FIELD_DESCRIPTION_MAX && !LINE_BREAK.test(d) && !d.startsWith('@type ')

const mockLook = (target: ProjectTarget) => {
  const name = MOCK_PROJECT_NAME[target] ?? null
  return { color: null, display_name: name, icon: null, active: name !== null }
}

const SAVE_VALUES = { gold: 5200, level: 12, inventory: { gem: 50 } }
const SAVE_DEFAULTS = { gold: 0, level: 1, inventory: null }
const resetAccounts = new Set<string>()

let mockAiConnections = [
  { id: 'g1', client_name: 'Claude', created_at: addDays(kstToday(), -3) + 'T14:20:00+09:00', last_used_at: addDays(kstToday(), 0) + 'T10:05:00+09:00' },
  { id: 'g2', client_name: 'Claude Code', created_at: addDays(kstToday(), -1) + 'T09:00:00+09:00', last_used_at: null as string | null },
]

// AI 승인 대기 — 대기 여섯(우편·설정·데이터 수정 둘·쿠폰·채팅 공지)과 처리된 둘. 한꺼번에 승인할 때 일부 실패가 보이게 id 9 는 승인하면 실패한다(failWith). 플레이어 a9 의 지금 값은 플레이어 데이터 가짜 값과 같다.
type MockPending = {
  id: number; action: string; params: Record<string, unknown>; snapshot: Record<string, unknown> | null; requested_by: string
  requested_at: string; status: 'pending' | 'running' | 'approved' | 'rejected' | 'failed'; decided_by: string | null; decided_at: string | null
  result: unknown; error: string | null
  failWith?: string
}
const pendingRow = (o: Partial<MockPending> & Pick<MockPending, 'id' | 'action' | 'params'>): MockPending => ({
  snapshot: null, requested_by: MOCK_EMAIL, requested_at: addDays(kstToday(), 0) + 'T10:00:00+09:00', status: 'pending',
  decided_by: null, decided_at: null, result: null, error: null, ...o,
})
const mockAiPending: MockPending[] = [
  pendingRow({
    id: 9, action: 'userData.update', requested_at: addDays(kstToday(), 0) + 'T11:40:00+09:00',
    params: { accountId: 'a8', patch: { gold: 500 } }, snapshot: { accountId: 'a8', before: { gold: 90 } },
    failWith: '요청한 뒤 값이 바뀌어 실행하지 않았습니다: gold',
  }),
  pendingRow({
    id: 8, action: 'chat.notice', requested_at: addDays(kstToday(), 0) + 'T11:30:00+09:00',
    params: { channelId: 'c1', content: '오늘 밤 10시에 이벤트가 시작됩니다.' },
  }),
  pendingRow({
    id: 5, action: 'mails.send', requested_at: addDays(kstToday(), 0) + 'T11:20:00+09:00',
    params: {
      mode: 'server', serverId: 'GLOBAL', title: '점검 보상', content: '점검으로 불편을 드려 죄송합니다.\n보상을 받아 주세요.',
      localized: { en: { title: 'Maintenance reward', content: 'Sorry for the inconvenience.' } },
      items: [{ key: 'gem', count: 100 }], category: 'default', expiresDays: 7,
      openForNew: true, push: true, pushIsAd: false,
    },
  }),
  pendingRow({
    id: 7, action: 'game.settingsUpdate', requested_at: addDays(kstToday(), 0) + 'T11:05:00+09:00',
    params: { withdrawalDelayDays: 14, guestInactiveDays: 0 },
  }),
  pendingRow({
    id: 4, action: 'userData.update', requested_at: addDays(kstToday(), 0) + 'T10:42:00+09:00',
    params: { accountId: 'a9', patch: { gold: 10000, level: 12 } }, snapshot: { accountId: 'a9', before: { gold: 4800, level: 11 } },
  }),
  pendingRow({
    id: 3, action: 'coupons.create', requested_at: addDays(kstToday(), 0) + 'T09:15:00+09:00',
    params: { kind: 'keyword', title: '주말 이벤트', code: 'WEEKEND', items: [{ key: 'gold', count: 5000 }] },
  }),
  pendingRow({
    id: 6, action: 'mails.send', status: 'running', decided_by: MOCK_EMAIL, decided_at: addDays(kstToday(), -1) + 'T19:00:00+09:00',
    requested_at: addDays(kstToday(), -1) + 'T18:50:00+09:00', params: { mode: 'all', title: '사과 보상', items: [{ key: 'gem', count: 50 }] },
  }),
  pendingRow({
    id: 7, action: 'mails.send', requested_at: addDays(kstToday(), 0) + 'T08:40:00+09:00',
    params: { mode: 'players', accountIds: ['a9', 'b0c7e1d2-0000-4000-8000-000000000042', 'e5f60718-0000-4000-8000-000000000999'], title: '문의 보상', items: [{ key: 'gold', count: 1000 }], expiresDays: 14 },
  }),
  pendingRow({
    id: 2, action: 'chat.notice', status: 'approved', decided_by: MOCK_EMAIL, decided_at: addDays(kstToday(), -1) + 'T18:02:00+09:00',
    requested_at: addDays(kstToday(), -1) + 'T18:00:00+09:00', params: { channelId: 'c1', content: '오늘 저녁 8시 점검이 있습니다.' },
  }),
  pendingRow({
    id: 1, action: 'userData.update', status: 'failed', decided_by: MOCK_EMAIL, decided_at: addDays(kstToday(), -2) + 'T15:10:00+09:00',
    requested_at: addDays(kstToday(), -2) + 'T15:00:00+09:00', params: { accountId: 'a8', patch: { gold: 300 } },
    snapshot: { accountId: 'a8', before: { gold: 120 } }, error: '요청한 뒤 값이 바뀌어 실행하지 않았습니다: gold',
  }),
]

let mockInvites: {
  email: string; display_name: string; invited_by: string | null; invited_at: string; has_password: boolean; must_change: boolean
}[] = [
  { email: 'dev.kim@example.com', display_name: '김개발', invited_by: MOCK_EMAIL, invited_at: '2026-11-03T02:10:00.000Z', has_password: false, must_change: false },
  { email: 'ops.lee@example.com', display_name: '이운영', invited_by: MOCK_EMAIL, invited_at: '2026-10-21T08:30:00.000Z', has_password: true, must_change: false },
]
// 초기화로 받은 임시 비밀번호(이메일 → 비밀번호). 그 비밀번호로 로그인하면 새 비밀번호를 정하는 창이 뜬다.
const mockTempPasswords = new Map<string, string>()

type MockOperator = { email: string; display_name: string; disabled_at: string | null; created_at: string; created_by: string | null }
const mockOperators: Record<string, MockOperator[]> = {}
// 운영자는 트루베이스 구성원(초대 목록)과 같은 사람이다. 운영자2는 초대 방식 전부터 있던 사람이라 초대 목록에 없다.
function operatorsOf(target: ProjectTarget): MockOperator[] {
  return (mockOperators[target] ??= [
    { email: 'ops.lee@example.com', display_name: '이운영', disabled_at: null, created_at: addDays(kstToday(), -40) + 'T10:00:00+09:00', created_by: MOCK_EMAIL },
    { email: 'ops2@local', display_name: '운영자2', disabled_at: addDays(kstToday(), -5) + 'T10:00:00+09:00', created_at: addDays(kstToday(), -20) + 'T10:00:00+09:00', created_by: MOCK_EMAIL },
  ])
}

// 우편 › 예약 목록에서 켜고 끈 값. 새로고침하면 처음 값으로 돌아간다.
const scheduleActive = new Map<string, boolean>()

type MockDraft = { id: number; feature: string; action: string; object_name: string; params: Record<string, unknown>; created_at: string; operator: string }
const mockDrafts: Record<string, MockDraft[]> = {}
const draftsOf = (target: ProjectTarget) => (mockDrafts[target] ??= [])

/** 원격 설정 키 하나의 대기 변경에 값 고치기를 쌓는다 — 서버처럼 키마다 대기 변경 하나, 전체 값을 들고 있다. */
function stageConfigItem(target: ProjectTarget, key: string, change: (v: Record<string, unknown>) => Record<string, unknown>) {
  const drafts = draftsOf(target)
  let d = drafts.find((x) => x.feature === 'remote_config' && x.object_name === key && x.action !== 'delete')
  if (!d) {
    const live = remoteConfigRows.find((r) => r.key === key)
    if (!live) throw new Error(`remote_config_key_not_found: ${key}`)
    d = { id: (drafts.at(-1)?.id ?? 0) + 1, feature: 'remote_config', action: 'update', object_name: key,
      params: { value_json: live.value_json, enabled: live.enabled, requires_auth: live.requires_auth }, created_at: new Date().toISOString(), operator: MOCK_EMAIL }
    drafts.push(d)
  }
  d.params = { ...d.params, value_json: change((d.params['value_json'] as Record<string, unknown>) ?? {}) }
  return { id: d.id }
}

// 우편 내역에서 지운 개별 우편(새로고침하면 되살아난다).
const deletedMailIds = new Set<string>()

// 우편 내역의 "점검 보상" — 긴 본문·언어 두 개로 전문 보기를 확인한다.
const MAINT_MAIL = {
  title: '점검 보상',
  content: '안녕하세요, 운영팀입니다.\n\n오늘 진행한 정기 점검이 예정보다 길어져 불편을 드려 죄송합니다. 기다려 주신 모든 분께 감사의 뜻으로 보석을 보내 드립니다.\n\n받은 보석은 우편함에서 7일 안에 받아 주세요. 기간이 지나면 우편이 사라집니다.\n\n앞으로 더 안정적인 서비스로 찾아뵙겠습니다.',
  localized: {
    en: { title: 'Maintenance compensation', content: 'Hello, this is the operations team.\n\nToday\'s scheduled maintenance ran longer than planned. As a thank-you for your patience, we are sending gems to every player.\n\nPlease claim them from your mailbox within 7 days.' },
    ja: { title: 'メンテナンス補償', content: '運営チームです。\n\n本日の定期メンテナンスが予定より長引き、ご不便をおかけしました。お詫びとしてジェムをお送りします。' },
  },
}

// 아이템 카탈로그 — 데이터 필드 목록(userData.columns)과 맞춘다. 추가·이름 수정·삭제가 새로고침 전까지 남는다.
// 지급 방식: 숫자 필드가 있으면 auto, 골랐는데 없으면 missing, 숫자가 아닌 필드와 이름이 같으면 blocked,
// 리스트·딕셔너리 필드의 원소 꼴은 그 필드에 저장된 값의 모양에 맞으면 auto(potions.hp), 안 맞으면 blocked —
// 판정은 화면과 같은 elementFits(서버 ts_mail_grantable_key 와 같은 규칙).
type MockGameItem = { key: string; display_name: string; created_at: string; source: 'save' | 'manual'; grant_mode: 'auto' | 'game' | 'missing' | 'blocked' }
const MOCK_NUMERIC_FIELDS = ['gold', 'level']
const MOCK_COLLECTION_FIELDS: Record<string, CollectionKind> = { inventory: 'other', potions: 'dict', stage_clears: 'list', heroes: 'other', crops: 'dict' }
const mockCollectionOf = (key: string) => {
  const field = elementField(key)
  return field !== null && field in MOCK_COLLECTION_FIELDS ? MOCK_COLLECTION_FIELDS[field] : undefined
}
const mockGrantable = (key: string) => {
  if (MOCK_NUMERIC_FIELDS.includes(key)) return true
  const kind = mockCollectionOf(key)
  return kind !== undefined && elementFits(key, kind)
}
const mockGameItems: Record<string, MockGameItem[]> = {}
// ── 결제 상품 ── 결제 수는 상품 ID 로만 정한다(같은 상품은 늘 같은 수).
type MockProduct = {
  product_id: string; title: string; content: string; localized: Record<string, { title: string; content: string }> | null
  items: { key: string; count: number }[]; updated_at: string; updated_by: string
}
const PRODUCT_RECENT: Record<string, number> = { 'gem_pack_small': 412, 'gem_pack_large': 96, 'starter_bundle': 230, 'monthly_pass': 58 }
const purchaseProducts = new Map<string, MockProduct>([
  ['gem_pack_small', {
    product_id: 'gem_pack_small', title: '보석 꾸러미', content: '구매해 주셔서 감사합니다.', localized: { en: { title: 'Gem Pack', content: 'Thank you for your purchase.' } },
    items: [{ key: 'gem', count: 100 }], updated_at: addDays(kstToday(), -6) + 'T14:20:00+09:00', updated_by: MOCK_EMAIL,
  }],
  ['starter_bundle', {
    product_id: 'starter_bundle', title: '시작 꾸러미', content: '', localized: null,
    items: [{ key: 'gem', count: 300 }, { key: 'gold', count: 10000 }, { key: 'ticket', count: 5 }],
    updated_at: addDays(kstToday(), -2) + 'T10:05:00+09:00', updated_by: MOCK_EMAIL,
  }],
])

function gameItemsOf(target: ProjectTarget): MockGameItem[] {
  return (mockGameItems[target] ??= [
    { key: 'gem', display_name: '보석', created_at: addDays(kstToday(), -30) + 'T10:00:00+09:00', source: 'manual', grant_mode: 'game' },
    { key: 'gold', display_name: '골드', created_at: addDays(kstToday(), -30) + 'T10:01:00+09:00', source: 'manual', grant_mode: 'auto' },
    { key: 'old_coin', display_name: '옛 코인', created_at: addDays(kstToday(), -20) + 'T11:00:00+09:00', source: 'save', grant_mode: 'missing' },
    { key: 'ticket', display_name: '입장권', created_at: addDays(kstToday(), -12) + 'T09:30:00+09:00', source: 'manual', grant_mode: 'game' },
    { key: 'inventory', display_name: '가방', created_at: addDays(kstToday(), -8) + 'T15:00:00+09:00', source: 'manual', grant_mode: 'blocked' },
    { key: 'potions.hp', display_name: '체력 물약', created_at: addDays(kstToday(), -3) + 'T14:00:00+09:00', source: 'save', grant_mode: 'auto' },
  ])
}

const HANDLERS: Record<string, Handler> = {
  'push.get': () => ({ triggers: pushTriggers, ad: pushAd, devices: { android: 1284, ios: 512, ad_consent: 936 } }),
  'push.updateTrigger': (_t, p) => {
    pushTriggers = pushTriggers.map((t) => t.code !== p['code'] ? t : {
      ...t,
      ...(typeof p['title'] === 'string' ? { title: p['title'] } : {}),
      ...(typeof p['body'] === 'string' ? { body: p['body'] } : {}),
      ...(p['localized'] && typeof p['localized'] === 'object' ? { localized: p['localized'] as MockPushTrigger['localized'] } : {}),
      updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL,
    })
    return null
  },
  'push.updateAd': (_t, p) => {
    pushAd = {
      ...pushAd,
      ...(typeof p['titlePrefix'] === 'string' ? { title_prefix: p['titlePrefix'] } : {}),
      ...(typeof p['footer'] === 'string' ? { footer: p['footer'] } : {}),
      ...(p['localized'] && typeof p['localized'] === 'object' ? { localized: p['localized'] as typeof pushAd.localized } : {}),
      updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL,
    }
    return null
  },
  'push.stats': () => ({
    by_trigger: [
      { trigger: 'mail', status: 'sent', count: 4210 }, { trigger: 'mail', status: 'skipped', count: 380 },
      { trigger: 'mail', status: 'failed', count: 12 },
      { trigger: 'support_reply', status: 'sent', count: 37 }, { trigger: 'support_reply', status: 'skipped', count: 4 },
    ],
    pending: 0,
    recent_problems: [
      { id: 9012, trigger: 'mail', status: 'failed', result: 'FCM 503: 잠시 뒤 다시', created_at: new Date(Date.now() - 2 * 3600_000).toISOString() },
      { id: 9007, trigger: 'mail', status: 'skipped', result: '광고 수신 미동의', created_at: new Date(Date.now() - 3 * 3600_000).toISOString() },
      { id: 8990, trigger: 'support_reply', status: 'skipped', result: '등록된 기기 없음', created_at: new Date(Date.now() - 26 * 3600_000).toISOString() },
    ],
  }),
  'support.list': (_t, p) => {
    const search = String(p['search'] ?? '').trim().toLowerCase()
    const rows = supportTickets
      .filter((t) => !p['status'] || t.status === p['status'])
      .filter((t) => p['categoryId'] == null || t.category_id === Number(p['categoryId']))
      .filter((t) => !search || (t.display_name ?? '').toLowerCase().includes(search) || t.user_id.includes(search))
      .filter((t) => !p['accountId'] || t.account_id === p['accountId'])
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    const offset = Number(p['offset'] ?? 0)
    const limit = Number(p['limit'] ?? 50)
    const count = (s: MockSupportTicket['status']) => supportTickets.filter((t) => t.status === s).length
    return {
      total: rows.length,
      counts: { open: count('open'), answered: count('answered'), closed: count('closed') },
      rows: rows.slice(offset, offset + limit).map(supportRow),
    }
  },
  'support.get': (_t, p) => {
    const t = supportTickets.find((x) => x.id === p['ticketId'])
    if (!t) throw new Error('문의를 찾을 수 없습니다.')
    return {
      ...supportRow(t), category_id: t.category_id, meta: t.meta,
      messages: t.messages.map((m) => ({ ...m, attachments: m.attachments.map((path) => ({ path, url: mockShot(SHOT_COLOR[path] ?? '#64748b') })) })),
    }
  },
  'support.reply': (_t, p) => {
    if (supportTickets.some((t) => t.id === p['ticketId'] && t.status === 'closed')) throw new Error('종료된 문의입니다. 다시 연 뒤 답하세요.')
    supportTickets = supportTickets.map((t) => t.id !== p['ticketId'] ? t : {
      ...t, status: 'answered', last_message_at: new Date().toISOString(),
      messages: [...t.messages, { id: t.messages.length + 1, sender: 'admin', body: String(p['body'] ?? ''), attachments: [], admin_email: MOCK_EMAIL, created_at: new Date().toISOString() }],
    })
    return null
  },
  'support.setStatus': (_t, p) => {
    supportTickets = supportTickets.map((t) => t.id !== p['ticketId'] ? t : { ...t, status: p['status'] as MockSupportTicket['status'] })
    return null
  },
  'legal.list': (_t, p) => legalRows(String(p['kind'])),
  'legal.save': (_t, p) => {
    const kind = p['kind'] as 'privacy' | 'terms'
    const date = String(p['effectiveDate'] ?? '')
    const body = String(p['body'] ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('legal_effective_date_missing')
    if (!body.trim()) throw new Error('legal_body_empty')
    const lastPub = legalDocs.filter((d) => d.kind === kind && d.published_at).sort((a, b) => b.version - a.version)[0]
    if (lastPub && date < lastPub.effective_date) throw new Error('legal_effective_date_before_published')
    const localized = (p['localized'] ?? {}) as Record<string, string>
    const now = new Date().toISOString()
    if (p['id'] != null) {
      const d = legalDocs.find((x) => x.id === p['id'])
      if (!d || d.published_at) throw new Error('legal_not_editable')
      Object.assign(d, { effective_date: date, body, localized, updated_at: now, updated_by: MOCK_EMAIL })
      return { id: d.id }
    }
    const id = Math.max(0, ...legalDocs.map((d) => d.id)) + 1
    const version = Math.max(0, ...legalDocs.filter((d) => d.kind === kind).map((d) => d.version)) + 1
    legalDocs = [...legalDocs, { id, kind, version, effective_date: date, body, localized, published_at: null, updated_at: now, updated_by: MOCK_EMAIL }]
    return { id }
  },
  'legal.publish': (_t, p) => {
    const d = legalDocs.find((x) => x.id === p['id'])
    if (!d || d.published_at) throw new Error('legal_not_editable')
    d.published_at = new Date().toISOString()
    return null
  },
  'legal.delete': (_t, p) => {
    const d = legalDocs.find((x) => x.id === p['id'])
    if (!d || d.published_at) throw new Error('legal_not_editable')
    legalDocs = legalDocs.filter((x) => x.id !== d.id)
    return null
  },
  'supportFaqs.list': () => supportFaqs.map((f) => ({ ...f, category: supportCategories.find((c) => c.id === f.category_id)?.name ?? null })),
  'supportFaqs.upsert': (_t, p) => {
    const next = {
      category_id: p['categoryId'] == null ? null : Number(p['categoryId']),
      question: String(p['question'] ?? '').trim(), answer: String(p['answer'] ?? '').trim(),
      localized: (p['localized'] ?? {}) as MockFaq['localized'],
    }
    // 서버와 같이 빈 순서·사용 여부는 원래 값을 둔다.
    supportFaqs = p['id'] == null
      ? [...supportFaqs, { id: Math.max(0, ...supportFaqs.map((f) => f.id)) + 1, ...next, sort_order: Number(p['sortOrder'] ?? 0), is_active: p['isActive'] !== false }]
      : supportFaqs.map((f) => f.id === p['id'] ? {
          ...f, ...next,
          sort_order: p['sortOrder'] == null ? f.sort_order : Number(p['sortOrder']),
          is_active: p['isActive'] == null ? f.is_active : p['isActive'] === true,
        } : f)
    supportFaqs.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    return null
  },
  'supportFaqs.setActive': (_t, p) => {
    supportFaqs = supportFaqs.map((f) => f.id === p['id'] ? { ...f, is_active: p['isActive'] === true } : f)
    return null
  },
  'supportCategories.setActive': (_t, p) => {
    supportCategories = supportCategories.map((c) => c.id === p['id'] ? { ...c, is_active: p['isActive'] === true } : c)
    return null
  },
  'supportFaqs.reorder': (_t, p) => {
    const ids = (p['ids'] as number[]) ?? []
    supportFaqs = supportFaqs
      .map((f) => ({ ...f, sort_order: ids.includes(f.id) ? ids.indexOf(f.id) + 1 : f.sort_order }))
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    return null
  },
  'supportFaqs.delete': (_t, p) => {
    supportFaqs = supportFaqs.filter((f) => f.id !== p['id'])
    return null
  },
  'supportCategories.list': () => supportCategories.map((c) => ({ ...c, tickets: supportTickets.filter((t) => t.category_id === c.id).length })),
  'supportCategories.upsert': (_t, p) => {
    const name = String(p['name'] ?? '').trim()
    if (supportCategories.some((c) => c.name === name && c.id !== p['id'])) throw new Error('같은 이름의 분류가 이미 있습니다.')
    const next = {
      name, localized: (p['localized'] ?? {}) as Record<string, string>,
    }
    supportCategories = p['id'] == null
      ? [...supportCategories, { id: Math.max(...supportCategories.map((c) => c.id)) + 1, ...next, sort_order: Number(p['sortOrder'] ?? 0), is_active: p['isActive'] !== false }]
      : supportCategories.map((c) => c.id === p['id'] ? {
          ...c, ...next,
          sort_order: p['sortOrder'] == null ? c.sort_order : Number(p['sortOrder']),
          is_active: p['isActive'] == null ? c.is_active : p['isActive'] === true,
        } : c)
    supportCategories.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    return null
  },
  'auth.consoleLook': (target) => mockLook(target),
  'settings.getConsole': (target) => ({ ...mockLook(target), updated_at: null, updated_by: null }),
  'auth.activateProject': (target, p) => {
    if (MOCK_PROJECT_NAME[target]) throw new Error('다른 사람이 방금 이 프로젝트를 만들었습니다. 목록을 새로 고친 뒤 다시 시도해 주세요.')
    const name = String(p['displayName'] ?? '').trim()
    if (!name) throw new Error('프로젝트 이름을 입력해 주세요.')
    MOCK_PROJECT_NAME[target] = name
    return { look: { ...mockLook(target), updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL }, token: mockToken() }
  },
  // ── 트루베이스 초대 저장소(/hub) ── 메모리에만 둔다(새로고침하면 처음 값).
  // 비밀번호 로그인: 초기화로 받은 임시 비밀번호면 새 비밀번호를 정하라고 답한다. 그 밖의 비밀번호는 아무거나 통과.
  'hub.login': (_t, p) => {
    const email = String(p['email'] ?? '').trim().toLowerCase()
    const pending = typeof p['password'] === 'string' && mockTempPasswords.get(email) === p['password']
    return { token: mockToken(), email: pending ? email : MOCK_EMAIL, invited: true, isMaster: !pending, mustChange: pending }
  },
  'auth.hubLogin': () => ({ token: mockToken() }),
  'hub.passwords.reset': (_t, p) => {
    const found = mockInvites.find((i) => i.email === p['email'])
    if (!found) throw new Error('트루베이스에 초대된 사람만 비밀번호를 받을 수 있습니다.')
    const password = 'Mock' + Math.random().toString(36).slice(2, 10)
    mockTempPasswords.set(found.email, password)
    found.has_password = true
    found.must_change = true
    return { password }
  },
  'hub.passwords.change': (_t, p) => {
    const next = String(p['newPassword'] ?? '')
    if (next.length < 8) throw new Error('비밀번호는 8자 이상이어야 합니다.')
    if (next === p['currentPassword']) throw new Error('지금과 다른 비밀번호를 넣어 주세요.')
    for (const [email, temp] of mockTempPasswords) {
      if (temp !== p['currentPassword']) continue
      mockTempPasswords.delete(email)
      const found = mockInvites.find((i) => i.email === email)
      if (found) found.must_change = false
    }
    return { token: mockToken(), email: MOCK_EMAIL, invited: true, isMaster: true, mustChange: false }
  },
  'hub.members.list': () => mockInvites.map((i) => ({ email: i.email, display_name: i.display_name })),
  'hub.invites.list': () => [...mockInvites].sort((a, b) => b.invited_at.localeCompare(a.invited_at)),
  'hub.invites.add': (_t, p) => {
    const email = String(p['email'] ?? '').trim().toLowerCase()
    const name = String(p['displayName'] ?? '').trim()
    const found = mockInvites.find((i) => i.email === email)
    if (found) found.display_name = name
    else mockInvites.push({ email, display_name: name, invited_by: MOCK_EMAIL, invited_at: new Date().toISOString(), has_password: false, must_change: false })
    return null
  },
  'hub.invites.remove': (_t, p) => {
    mockInvites = mockInvites.filter((i) => i.email !== p['email'])
    return null
  },
  // AI 연결 — 내 연결 목록·끊기.
  'hub.ai.connections.list': () => mockAiConnections,
  'hub.ai.connections.revoke': (_t, p) => {
    mockAiConnections = mockAiConnections.filter((c) => c.id !== p['id'])
    return null
  },
  'project.getConnection': (target) => ({
    url: `https://${target}-mock.supabase.co`,
    publishableKey: `sb_publishable_${target}_mock`,
  }),
  'project.issueGeneratorToken': (target) => ({
    token: `eyJhbGciOiJIUzI1NiJ9.${target}-generator-mock.signature`,
    expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  }),
  'session.me': () => ({ email: MOCK_EMAIL, isMaster: true }),
  // 복사해서 준다 — 같은 배열을 주면 화면 상태가 "그대로"로 보여 다시 그리지 않는다.
  'schema.getDraft': (target) => ({ rows: [...draftsOf(target)] }),
  'dashboard.stats': () => {
    const today = kstToday()
    const week = Array.from({ length: 7 }, (_, i) => dayStats(addDays(today, -i)))
    // 최근 7일 환불은 구매 내역 표본에서 센다(규칙 4) — 시험 결제는 건수에서, 무료 결제는 금액에서도 뺀다(서버와 같은 기준).
    const since = addDays(today, -6)
    const refunds = purchaseRows().filter((r) => r.refunded_at && String(r.refunded_at).slice(0, 10) >= since && r.is_test !== true)
    return {
      refunds_7d: refunds.length,
      refunds_7d_krw: refunds.filter((r) => !r.is_free).reduce((s, r) => s + (Number(r.price_amount_krw) || 0), 0),
      refund_players_7d: new Set(refunds.map((r) => r.user_id)).size,
      total_players: 12840, new_today: week[0]!.new, new_7d: week.reduce((s, d) => s + d.new, 0),
      active_today: week[0]!.total, banned_now: PLAYERS.filter(isBannedNow).length,
      purchases_today: 23, revenue_today_krw: 412000, revenue_7d_krw: 3289000, revenue_total_krw: 48120000,
    }
  },
  'ccu.stats': (_t, p) => ccuStats(Number(p['hours'] ?? 24)),
  'usage.stats': (_t, p) => usageStats(Number(p['hours'] ?? 24)),
  'activity.stats': (_t, p) => activityStats(Number(p['days'] ?? 30), String(p['signupPlatform'] ?? '')),
  'revenue.stats': (_t, p) => revenueStats(Number(p['days'] ?? 30)),
  'chat.stats': (_t, p) => chatStats(Number(p['days'] ?? 30)),
  // 서비스 연결 — 몇 개는 등록됨·몇 개는 없음으로 보여 입력·바꾸기 버튼이 둘 다 보이게 한다.
  'settings.getStoreStatus': () => ({
    rows: [
      { key: 'APPLE_BUNDLE_ID', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), -3) + 'T10:00:00+09:00', updatedBy: 'mock@local' },
      { key: 'APPLE_SHARED_SECRET', source: 'supabase', status: 'ok', updatedAt: null, updatedBy: null },
      { key: 'GOOGLE_PACKAGE_NAME', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), 0) + 'T09:00:00+09:00', updatedBy: 'mock@local' },
      { key: 'GOOGLE_SERVICE_ACCOUNT_JSON', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), -10) + 'T15:30:00+09:00', updatedBy: 'mock@local' },
      { key: 'APPLE_TEAM_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APPLE_KEY_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APPLE_PRIVATE_KEY', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APPLE_IAP_ISSUER_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APPLE_IAP_KEY_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APPLE_IAP_PRIVATE_KEY', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'FCM_SERVICE_ACCOUNT_JSON', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APNS_KEY_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'APNS_PRIVATE_KEY', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'GOOGLE_WEB_CLIENT_ID', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), -1) + 'T11:00:00+09:00', updatedBy: 'mock@local' },
      { key: 'APPLE_SERVICES_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'GOOGLE_WEB_CLIENT_SECRET', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), -1) + 'T11:05:00+09:00', updatedBy: 'mock@local' },
      { key: 'GOOGLE_IOS_CLIENT_ID', source: null, status: 'missing', updatedAt: null, updatedBy: null },
      { key: 'SUPABASE_MANAGEMENT_TOKEN', source: 'console', status: 'ok', updatedAt: addDays(kstToday(), -1) + 'T10:50:00+09:00', updatedBy: 'mock@local' },
    ],
    services: mockServices,
    authSync: mockAuthSync,
  }),
  // 값 저장 — Sign in with Apple Private key 를 넣으면 Secret Key 를 못 만든 것처럼 답해 반영 실패 표시를 볼 수 있게 한다.
  'settings.setServerConfig': (_t, p) => {
    if (p['key'] !== 'APPLE_PRIVATE_KEY') return null
    const message = 'Sign in with Apple 키로 Secret Key 를 만들지 못해 그것만 빼고 반영했습니다. Private key 를 확인해 주세요.'
    mockAuthSync = { finishedAt: new Date().toISOString(), ok: false, message }
    return { authSync: { ok: false, message } }
  },
  // 가짜 반영 — 한 번은 실패, 다음은 성공으로 번갈아 답해 두 상태 줄을 다 볼 수 있게 한다.
  'settings.syncAuth': () => {
    const ok = mockAuthSync.ok !== true
    mockAuthSync = ok
      ? { finishedAt: new Date().toISOString(), ok: true, message: '기본 설정 · Google · 돌아올 주소' }
      : { finishedAt: new Date().toISOString(), ok: false, message: 'Supabase 액세스 토큰이 맞지 않거나 권한이 모자랍니다. 토큰을 다시 넣어 주세요.' }
    if (!ok) throw new Error(mockAuthSync.message ?? '반영하지 못했습니다.')
    return { message: mockAuthSync.message }
  },
  'settings.setServiceEnabled': (_t, p) => {
    mockServices = { ...mockServices, [String(p['service'])]: p['enabled'] === true }
    return { services: mockServices }
  },
  // 플레이어 데이터·데이터 필드 — 목록(배열)을 받는 화면이라 기본 응답(묶음)으로는 화면이 멈춘다.
  'players.list': (_t, p) => playerList(p),
  'players.profile': (_t, p) => {
    const { banned_until: _b, ban_message: _m, ...profile } = playerOf(p)
    const id = profile.account_id
    // 유저 ID 는 약관 동의 기록과 같은 값 — 탈퇴 신청 목록에 있으면 그 값.
    const user_id = withdrawalRows.find((r) => r.account_id === id)?.user_id ?? `10${id.slice(1)}4471`
    return { ...profile, user_id }
  },
  'players.getNames': (_t, p) => (Array.isArray(p['accountIds']) ? p['accountIds'].map(String) : []).map((id) => {
    const pl = PLAYERS.find((x) => x.account_id === id)
    return { account_id: id, display_name: pl?.display_name ?? null, exists: !!pl }
  }),
  'players.setDisplayName': (_t, p) => {
    if (gameSettings.playnanoo) throw new Error('display_name_playnanoo')
    const pl = playerOf(p) as { display_name: string | null }
    pl.display_name = String(p['displayName'] ?? '').trim()
    return null
  },
  // 약관 동의 — 용사김은 이력 3건(초기화 전 지워진 계정의 동의 포함), 마법사이는 1건, 나머지는 없음.
  'legalConsents.list': (_t, p) => {
    const id = String(p['accountId'] ?? '')
    const c = (terms: number, privacy: number, ageOk: boolean, day: number, account: string | null) =>
      ({ terms_version: terms, privacy_version: privacy, age_confirmed: ageOk, agreed_at: addDays(kstToday(), day) + 'T10:00:00+09:00', account_id: account })
    const rows = id === 'a9' ? [c(3, 2, true, -2, 'a9'), c(2, 2, true, -40, 'a9'), c(1, 1, false, -120, null)]
      : id === 'a8' ? [c(3, 2, true, -5, 'a8')] : []
    return { userId: `10${id.slice(1)}4471`, rows }
  },
  'players.banInfo': (_t, p) => {
    const pl = playerOf(p)
    const banned = isBannedNow(pl)
    return { isBanned: banned, bannedUntil: banned ? pl.banned_until : null, banMessage: banned ? pl.ban_message : null }
  },
  // 차단·해제는 이 탭이 열려 있는 동안만 기억한다 — 새로 고치면 처음 값으로 돌아간다.
  'players.ban': (_t, p) => {
    const pl = playerOf(p)
    pl.banned_until = String(p['bannedUntil'])
    pl.ban_message = String(p['banMessage'] ?? '') || null
    return { ok: true }
  },
  'players.unban': (_t, p) => {
    const pl = playerOf(p)
    pl.banned_until = null
    pl.ban_message = null
    return { ok: true }
  },
  'matchRecords.player': (_t, p) => matchRecords(p),
  'dataManagement.searchPlayers': (_t, p) => {
    const search = String(p['search'] ?? '').trim()
    const rows = PLAYERS
      .filter((pl) => !search || (pl.display_name ?? '').includes(search) || pl.account_id.startsWith(search))
      .map((pl) => ({ account_id: pl.account_id, display_name: pl.display_name, updated_at: pl.last_activity_at }))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    // 쪽을 실제로 나눠 돌려준다 — 표 바닥 줄의 쪽 넘김을 가짜 데이터로도 눌러 볼 수 있게.
    const pageSize = Number(p['pageSize'] ?? 4)
    const page = Math.max(1, Number(p['page'] ?? 1))
    return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, pageSize }
  },
  'dataLogs.list': (_t, p) => {
    const search = String(p['search'] ?? '').trim()
    const rows = [
      // 한 번에 여러 칸이 바뀐 저장 — 값이 여럿 든 칸의 꼴을 보려고 둔다. 칸 이름은 플레이어 데이터 칸 목록, 값은 플레이어 상세 로그와 같다.
      { id: 12, account_id: 'a9', diff: { level: 11, gold: 4800 }, source: 'client', created_at: addDays(kstToday(), 0) + 'T09:12:00+09:00' },
      { id: 11, account_id: 'a8', diff: { inventory: { gem: 40 } }, source: 'admin', created_at: addDays(kstToday(), -1) + 'T18:40:00+09:00' },
      { id: 10, account_id: 'a9', diff: { gold: 900 }, source: 'client', created_at: addDays(kstToday(), -1) + 'T11:05:00+09:00' },
    ].map((r) => ({ ...r, display_name: playerNameOf(r.account_id) }))
      .filter((r) => !p['accountId'] || r.account_id === p['accountId'])
      .filter((r) => !search || r.account_id.startsWith(search) || (r.display_name ?? '').includes(search))
      // 바뀐 필드 — 고른 필드 중 하나라도 diff 에 키가 있는 기록(admin-api 와 같은 뜻).
      .filter((r) => {
        const fields = Array.isArray(p['fields']) ? (p['fields'] as string[]) : []
        return fields.length === 0 || fields.some((f) => Object.hasOwn(r.diff, f))
      })
    return { rows, total: rows.length, pageSize: 30 }
  },
  'chat.channels': () => ({
    rows: [
      { id: 'c1', kind: 'global', code: 'global', display_name: '전체 채팅', is_active: true },
      { id: 'c2', kind: 'direct', code: 'direct', display_name: '귓속말', is_active: true },
    ],
  }),
  'chat.messages': (_t, p) => {
    const search = String(p['search'] ?? '').trim()
    const msg = (id: number, channel_id: string, account_id: string | null, content: string, o: Partial<Record<string, unknown>> = {}) => ({
      id, channel_id, account_id, user_id: `10${id}4471`, display_name: playerNameOf(account_id) ?? '', content,
      created_at: addDays(kstToday(), 0) + `T1${id}:00:00+09:00`, deleted_at: null, deleted_by: null, is_notice: false,
      to_account_id: null, to_display_name: null, ...o,
    })
    const rows = [
      msg(4, 'c1', null, '오늘 저녁 점검이 있습니다.', { is_notice: true, display_name: '운영팀' }),
      msg(3, 'c1', 'a9', '파티 구합니다'),
      msg(2, 'c2', 'a8', '같이 하실래요?', { to_account_id: 'a9', to_display_name: '용사김' }),
      msg(1, 'c1', 'a7', '안녕하세요'),
    ]
      .filter((m) => !p['channelId'] || m.channel_id === p['channelId'])
      .filter((m) => !p['accountId'] || m.account_id === p['accountId'])
      .filter((m) => !search || m.display_name.includes(search) || m.content.includes(search))
    if (p['order'] === 'asc') rows.reverse()
    return { rows, total: rows.length, pageSize: 30 }
  },
  'chat.mutes': (_t, p) => {
    const rows = [
      { id: 1, account_id: 'a6', channel_id: null, until: addDays(kstToday(), 3) + 'T00:00:00+09:00', reason: '도배', created_by: MOCK_EMAIL, created_at: addDays(kstToday(), -1) + 'T09:00:00+09:00' },
      { id: 2, account_id: 'a8', channel_id: 'c1', until: addDays(kstToday(), 1) + 'T12:00:00+09:00', reason: '욕설', created_by: MOCK_EMAIL, created_at: addDays(kstToday(), -2) + 'T15:00:00+09:00' },
    ].map((r) => ({ ...r, display_name: playerNameOf(r.account_id) }))
    // 서버처럼 정렬을 고르면 해제 시각 순, 아니면 등록한 순(최신 먼저).
    const order = p['order']
    if (order === 'asc' || order === 'desc') rows.sort((a, b) => (a.until < b.until ? -1 : 1) * (order === 'asc' ? 1 : -1))
    return { rows, total: rows.length, pageSize: 30 }
  },
  'mails.getRecords': () => {
    const rows = [
      { id: 'r1', account_id: 'a9', user_id: '1094471', category: 'default', ...MAINT_MAIL, items: [{ key: 'gem', count: 10 }], items_claimed_at: addDays(kstToday(), 0) + 'T10:00:00+09:00', deleted_at: null, expires_at: addDays(kstToday(), 7) + 'T00:00:00+09:00', created_at: addDays(kstToday(), -1) + 'T12:00:00+09:00', server_code: 'GLOBAL' },
      { id: 'r2', account_id: null, user_id: '109876543210987654321', category: 'default', ...MAINT_MAIL, items: [{ key: 'gem', count: 10 }], items_claimed_at: null, deleted_at: null, expires_at: addDays(kstToday(), 7) + 'T00:00:00+09:00', created_at: addDays(kstToday(), -1) + 'T12:00:00+09:00', server_code: 'GLOBAL' },
      { id: 'r3', account_id: 'a9', user_id: '1094471', category: 'event', title: '이벤트 안내', content: '이번 주말 접속 이벤트가 열립니다.', localized: null, items: null, items_claimed_at: null, deleted_at: null, expires_at: addDays(kstToday(), 14) + 'T00:00:00+09:00', created_at: addDays(kstToday(), -2) + 'T18:00:00+09:00', server_code: 'GLOBAL' },
    ].filter((r) => !deletedMailIds.has(r.id)).map((r) => ({ ...r, display_name: playerNameOf(r.account_id) }))
    return { rows, total: rows.length, pageSize: 20 }
  },
  // 서버처럼 안 받은 우편만 지운다 — 받은 우편(r1)을 넘겨도 건너뛴다.
  'mails.deleteMails': (_t, p) => {
    const claimed = new Set(['r1'])
    const ids = (Array.isArray(p['mailIds']) ? p['mailIds'] : []).map(String).filter((id) => !claimed.has(id) && !deletedMailIds.has(id))
    ids.forEach((id) => deletedMailIds.add(id))
    return { count: ids.length }
  },
  // 기본 분류는 설치 때 들어가는 행이다.
  // 시험 발송 대상 수 — 테스트 플레이어 가짜 데이터에서 시험 우편 받기를 켠 수.
  'mails.getRecipientCount': (_t, p) => (p['mode'] === 'operators' ? operatorAccounts.filter((o) => o.test_recipient && o.account_id).length : 0),
  'mails.getCategories': () =>({ rows: [{ key: 'default', display_name: '기본', created_at: addDays(kstToday(), -90) + 'T10:00:00+09:00' }, { key: 'event', display_name: '이벤트', created_at: addDays(kstToday(), -30) + 'T10:00:00+09:00' }] }),
  // 우편 내역 › 발송 단위. 'mails.getRecords' 의 "점검 보상"이 첫 묶음이다.
  'mails.getBatches': () => {
    const at = (d: number, t: string) => addDays(kstToday(), d) + `T${t}+09:00`
    const rows = [
      { id: 'b1', target_mode: 'all', title: '점검 보상', items: [{ key: 'gem', count: 10 }], recipient_count: 2, category: 'default', expires_at: at(7, '00:00:00'), created_by: MOCK_EMAIL, created_at: at(-1, '12:00:00'), server_code: 'GLOBAL', open_until: at(2, '00:00:00'), recalled_at: null },
      { id: 'b2', target_mode: 'players', title: '문의 보상 — 결제 누락 지급', items: [{ key: 'gem', count: 1200 }, { key: 'gold', count: 5000 }], recipient_count: 1, category: 'default', expires_at: at(30, '00:00:00'), created_by: MOCK_EMAIL, created_at: at(-3, '15:20:00'), server_code: null, open_until: null, recalled_at: null },
      { id: 'b3', target_mode: 'server', title: '잘못 보낸 우편', items: [{ key: 'gold', count: 100 }], recipient_count: 6, category: 'default', expires_at: at(7, '00:00:00'), created_by: MOCK_EMAIL, created_at: at(-5, '09:05:00'), server_code: 'KR', open_until: null, recalled_at: at(-5, '09:30:00') },
    ]
    return { rows, total: rows.length, pageSize: 20 }
  },
  'mails.getBatchDetail': (_t, p) => ({
    batch: { id: String(p['batchId'] ?? 'b1'), target_mode: 'all', ...MAINT_MAIL, items: [{ key: 'gem', count: 10 }], recipient_count: 2, category: 'default', expires_at: addDays(kstToday(), 7) + 'T00:00:00+09:00', created_by: MOCK_EMAIL, created_at: addDays(kstToday(), -1) + 'T12:00:00+09:00', server_code: 'GLOBAL',
      // 발송 단위 목록의 b1 과 같게 — 아직 새 플레이어에게 배달 중이다.
      open_until: (p['batchId'] ?? 'b1') === 'b1' ? addDays(kstToday(), 2) + 'T00:00:00+09:00' : null, recalled_at: null, recalled_count: 0 },
    stats: { claimed_count: 1, deleted_count: 0, unclaimed_count: 1 },
  }),
  'aiPending.list': (_t, p) => {
    const rows = mockAiPending.filter((r) => !p['status'] || r.status === p['status'])
    return { rows, total: rows.length, pageSize: 30 }
  },
  'aiPending.getCount': () => mockAiPending.filter((r) => r.status === 'pending').length,
  'aiPending.get': (_t, p) => mockAiPending.find((r) => r.id === Number(p['id'])) ?? null,
  'aiPending.approve': (_t, p) => {
    const r = mockAiPending.find((x) => x.id === Number(p['id']) && x.status === 'pending')
    if (!r) throw new Error('이미 처리된 요청입니다. 목록을 새로 고쳐 주세요.')
    if (r.failWith) {
      Object.assign(r, { status: 'failed', decided_by: MOCK_EMAIL, decided_at: new Date().toISOString(), error: r.failWith })
      throw new Error(r.failWith)
    }
    Object.assign(r, { status: 'approved', decided_by: MOCK_EMAIL, decided_at: new Date().toISOString() })
    return null
  },
  'aiPending.reject': (_t, p) => {
    const r = mockAiPending.find((x) => x.id === Number(p['id']) && x.status === 'pending')
    if (!r) throw new Error('이미 처리된 요청입니다. 목록을 새로 고쳐 주세요.')
    Object.assign(r, { status: 'rejected', decided_by: MOCK_EMAIL, decided_at: new Date().toISOString() })
    return null
  },
  'audit.list': (_t, p) => {
    const at = (d: number, t: string) => addDays(kstToday(), d) + `T${t}+09:00`
    const all = [
      { id: 4, email: MOCK_EMAIL, action: 'game.settingsUpdate', params: { withdrawalDelayDays: 14 }, created_at: at(0, '10:05:00'), via: 'ai' },
      { id: 3, email: MOCK_EMAIL, action: 'mails.send', params: { title: '점검 보상', mode: 'all' }, created_at: at(-1, '12:00:00'), via: null },
      { id: 2, email: MOCK_EMAIL, action: 'players.ban', params: { accountId: 'a2', reason: '부정 결제 의심', minutes: 1440 }, created_at: at(-2, '18:42:00'), via: null },
      { id: 1, email: 'operator@example.com', action: 'coupons.create', params: { title: '오픈 기념', code: 'WELCOME2026' }, created_at: at(-4, '10:15:00'), via: null },
    ]
    const rows = p['via'] === 'ai' ? all.filter((r) => r.via === 'ai') : p['via'] === 'console' ? all.filter((r) => r.via !== 'ai') : all
    return { rows, total: rows.length, pageSize: 20 }
  },
  'matchLobby.list': () => {
    const member = (account_id: string, status: string) => ({ account_id, display_name: playerNameOf(account_id) ?? '', status, metadata: null, invited_at: addDays(kstToday(), 0) + 'T09:00:00+09:00', responded_at: null })
    const rows = [
      { lobby_id: 'l1', game_code: 'pvp_1v1', name: '친선전', metadata: { map: 'desert', mode: 'ranked' }, host_account_id: 'a9', status: 'open', max_members: 2, created_at: addDays(kstToday(), 0) + 'T09:00:00+09:00', started_at: null, ended_at: null, expires_at: addDays(kstToday(), 1) + 'T09:00:00+09:00', members: [member('a9', 'accepted'), member('a8', 'invited')] },
    ]
    return { rows, total: rows.length, pageSize: 20 }
  },
  'leaderboard.list': () => ({
    rows: [{
      code: 'season', display_name: '시즌 랭킹', scope: 'global', record_type: 'best', sort_type: 'desc', rotation: 'none',
      rotation_period_seconds: null, rotation_anchor_at: null, rotation_tz: null, rotation_count: 1, next_rotation_at: null,
      ends_at: null, is_active: true, is_ended: false, current_entries: 2, columns: '',
    }],
  }),
  // 리더보드 목록의 columns 가 비어 있어 어느 리더보드도 쓰지 않는 필드다.
  'leaderboard.columns': () => ({
    all: [
      { column_name: 'stage', data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      { column_name: 'hero_power', data_type: 'bigint', is_nullable: 'NO', column_default: '0' },
    ],
    attached: [],
  }),
  'leaderboard.scores': () => {
    const rows = [
      { rank: 1, account_id: 'a9', user_id: '1094471', display_name: '용사김', score: 3200, score_achieved_at: addDays(kstToday(), 0) + 'T09:00:00+09:00', score_count: 12, server_code: 'GLOBAL' },
      { rank: 2, account_id: 'a7', user_id: '1074471', display_name: null, score: 2100, score_achieved_at: addDays(kstToday(), -1) + 'T09:00:00+09:00', score_count: 4, server_code: 'GLOBAL' },
      // 순위·통계 제외 테스트 플레이어(QA 폰) — 점수가 높아도 순위 없이 맨 뒤.
      { rank: null, hidden: true, account_id: 'a2', user_id: '1024471', display_name: 'QA폰', score: 9999, score_achieved_at: addDays(kstToday(), 0) + 'T08:00:00+09:00', score_count: 30, server_code: 'GLOBAL' },
    ]
    return { rows, total: rows.length, pageSize: 20, rotationCount: null, maxRotation: null, scope: 'global', dataColumns: [] }
  },
  'userData.columns': () => userDataCols.map((c) => ({ ...c })),
  // 데이터 필드 설명 — 서버 ts_admin_user_data_set_description 처럼 바로 저장하고, 같은 규칙으로 거절한다.
  'userData.setDescription': (_t, p) => {
    const col = userDataCols.find((c) => c.column_name === p['colname'])
    if (!col) throw new Error('Column does not exist')
    const d = typeof p['description'] === 'string' ? p['description'].trim() : ''
    if (!fieldDescriptionOk(d)) throw new Error(`field_description_invalid: ${col.column_name}`)
    col.description = d || null
    return null
  },
  // 변경 관리 — 담은 변경이 새로고침 전까지 남는다. 데이터 필드의 리스트·딕셔너리 타입은 서버 ts_admin_schema_stage 처럼 검사한다.
  'schema.stage': (target, p) => {
    const params = (p['params'] ?? {}) as Record<string, unknown>
    if (p['feature'] === 'user_data_field' && p['action'] === 'add' && typeof params['description'] === 'string'
      && !fieldDescriptionOk(params['description'].trim())) {
      throw new Error(`field_description_invalid: ${String(p['objectName'] ?? '')}`)
    }
    const fieldType = typeof params['field_type'] === 'string' ? params['field_type'].trim() : ''
    if (p['feature'] === 'user_data_field' && (p['action'] === 'add' || p['action'] === 'update') && fieldType) {
      const norm = normFieldType(fieldType)
      if (!norm) throw new Error(`field_collection_type_invalid: ${fieldType}`)
      if (p['action'] === 'add' && String(params['coltype'] ?? '').toLowerCase() !== 'jsonb') {
        throw new Error(`field_collection_type_needs_json: ${String(p['objectName'] ?? '')}`)
      }
      params['field_type'] = norm
    }
    const drafts = draftsOf(target)
    // 서버처럼 같은 필드의 대기 수정은 한 줄로 합친다 — 앞 값 위에 뒤 값을 덮고 같은 번호를 돌려준다.
    if ((p['feature'] === 'user_data_field' || p['feature'] === 'leaderboard_field') && p['action'] === 'update') {
      const same = drafts.find((d) => d.feature === p['feature'] && d.action === 'update' && d.object_name === String(p['objectName'] ?? ''))
      if (same) {
        same.params = { ...(same.params as Record<string, unknown>), ...params }
        return { id: same.id }
      }
    }
    const id = (drafts.at(-1)?.id ?? 0) + 1
    drafts.push({ id, feature: String(p['feature']), action: String(p['action']), object_name: String(p['objectName'] ?? ''), params, created_at: new Date().toISOString(), operator: MOCK_EMAIL })
    return { id }
  },
  'schema.discardDraft': (target, p) => {
    const drafts = draftsOf(target)
    if (typeof p['id'] === 'number') drafts.splice(0, drafts.length, ...drafts.filter((d) => d.id !== p['id']))
    else drafts.length = 0
    return null
  },
  // 가짜 데이터는 게시해도 필드·설정에 반영하지 않는다 — 대기 목록만 비운다.
  // 데이터 필드 추가·삭제·수정은 목록에 반영한다 — 추가 창에서 넣은 설명이 게시 뒤 목록에 보이는지 볼 수 있게.
  'schema.publish': (target) => {
    for (const d of draftsOf(target)) {
      if (d.feature !== 'user_data_field') continue
      const prm = d.params as Record<string, unknown>
      const i = userDataCols.findIndex((c) => c.column_name === d.object_name)
      if (d.action === 'drop' && i >= 0) userDataCols.splice(i, 1)
      if (d.action === 'add' && i < 0) {
        const desc = typeof prm['description'] === 'string' ? prm['description'].trim() : ''
        userDataCols.push({
          column_name: d.object_name, data_type: String(prm['coltype'] ?? 'text'), is_nullable: prm['nullable'] ? 'YES' : 'NO',
          column_default: typeof prm['default_sql'] === 'string' ? prm['default_sql'] : null,
          field_type: typeof prm['field_type'] === 'string' ? prm['field_type'] : null, description: desc || null,
        })
      }
      if (d.action === 'update' && i >= 0) {
        const c = userDataCols[i]!
        c.column_default = typeof prm['default_sql'] === 'string' ? prm['default_sql'] : null
        if ('field_type' in prm) c.field_type = typeof prm['field_type'] === 'string' ? prm['field_type'] : null
      }
    }
    draftsOf(target).length = 0
    return null
  },
  // 게시 이력 — 이름 없음 · 사람이 지은 이름 · 게시 창이 미리 채운 자동 이름이 그대로 저장된 것(태그로 보여야 한다).
  'schema.getVersions': () => {
    const at = (d: number, t: string) => addDays(kstToday(), d) + `T${t}+09:00`
    return { rows: [
      { id: 3, published_at: at(-1, '15:20:00'), operator: MOCK_EMAIL, label: '데이터 필드 추가, 원격 설정 삭제', reversible: false, status: 'published', reverted_at: null, reverted_by: null, op_count: 2,
        ops: [{ feature: 'user_data_field', action: 'add', object_name: 'emoticon_loadout', reversible: true }, { feature: 'remote_config', action: 'delete', object_name: 'old_event', reversible: false }] },
      { id: 2, published_at: at(-5, '11:00:00'), operator: MOCK_EMAIL, label: '겨울 이벤트 준비', reversible: true, status: 'published', reverted_at: null, reverted_by: null, op_count: 1,
        ops: [{ feature: 'remote_config', action: 'update', object_name: 'game', reversible: true }] },
      { id: 1, published_at: at(-12, '09:30:00'), operator: MOCK_EMAIL, label: null, reversible: true, status: 'published', reverted_at: null, reverted_by: null, op_count: 1,
        ops: [{ feature: 'user_data_field', action: 'add', object_name: 'crops', reversible: true }] },
    ] }
  },
  // 쿠폰·매치 보상 — 이것도 목록(배열)을 받는 화면이다. 아이템 이름은 두 화면이 같이 쓴다. 지급 방식은 gameItemsOf 위 설명.
  'gameItems.list': (target) => [...gameItemsOf(target)],
  // 서버처럼 같은 코드면 이름만 고치고, 데이터 필드 꼴 판정은 서버 오류 글을 그대로 흉내 낸다.
  'gameItems.upsert': (target, p) => {
    const key = String(p['key'] ?? '').trim()
    const name = typeof p['displayName'] === 'string' ? p['displayName'] : ''
    const items = gameItemsOf(target)
    const found = items.find((i) => i.key === key)
    if (found) { found.display_name = name; return null }
    // 서버와 같은 사유: 필드 이름 그대로 → item_field_not_numeric, 모양에 안 맞는 원소 꼴 → item_column_missing.
    if (p['source'] === 'save' && !mockGrantable(key)) {
      throw new Error(key in MOCK_COLLECTION_FIELDS ? '숫자가 아닌 데이터 필드 이름은 아이템 코드로 쓸 수 없습니다.' : '그 이름의 숫자 데이터 필드가 없습니다.')
    }
    const grant = mockGrantable(key) ? 'auto' : mockCollectionOf(key) !== undefined ? 'blocked' : 'game'
    items.push({ key, display_name: name, created_at: new Date().toISOString(), source: p['source'] === 'save' ? 'save' : 'manual', grant_mode: grant })
    return null
  },
  'gameItems.delete': (target, p) => {
    const items = gameItemsOf(target)
    const at = items.findIndex((i) => i.key === p['key'])
    if (at >= 0) items.splice(at, 1)
    return null
  },
  // 막힌 아이템(old_coin·inventory)에 아직 붙어 있는 것 — old_coin 은 여러 군데, inventory 는 남은 것 없음.
  'gameItems.usage': () => [
    { key: 'old_coin', pending_mails: 164, open_batches: 1, active_schedules: 1, active_coupons: 0 },
    { key: 'inventory', pending_mails: 0, open_batches: 0, active_schedules: 0, active_coupons: 0 },
  ],
  'gameItems.columns': (target) => {
    const registered = new Set(gameItemsOf(target).map((i) => i.key))
    return [
      { column_name: 'account_id', grantable: false, collection: false, collection_kind: null },
      ...MOCK_NUMERIC_FIELDS.map((c) => ({ column_name: c, grantable: true, collection: false, collection_kind: null })),
      ...Object.entries(MOCK_COLLECTION_FIELDS).map(([c, kind]) => ({ column_name: c, grantable: false, collection: true, collection_kind: kind })),
    ].map((c) => ({ ...c, registered: registered.has(c.column_name) }))
  },
  'coupons.list': () => [
    {
      id: 'c2', kind: 'keyword', title: '오픈 기념', content: '오픈을 축하합니다.', category: 'default',
      items: [{ key: 'gem', count: 100 }], expires_at: addDays(kstToday(), 14) + 'T23:59:00+09:00', mail_expires_days: 7,
      max_uses: null, used_count: 312, is_active: true, created_at: addDays(kstToday(), -6) + 'T10:00:00+09:00',
      code: 'WELCOME2026', issued_count: 1,
    },
    {
      id: 'c1', kind: 'normal', title: '사전 예약 보상', content: '사전 예약 감사 선물입니다.', category: 'default',
      items: [{ key: 'gold', count: 5000 }, { key: 'ticket', count: 3 }], expires_at: null, mail_expires_days: 30,
      max_uses: 1, used_count: 87, is_active: true, created_at: addDays(kstToday(), -20) + 'T09:00:00+09:00',
      code: null, issued_count: 200,
    },
  ],
  // 공용 코드(c2)는 코드 하나에 사용한 줄마다 한 줄.
  'coupons.codes': (_t, p) => p['id'] === 'c2' ? [
    { code: 'WELCOME2026', redeemed_at: addDays(kstToday(), -2) + 'T20:15:00+09:00', account_id: 'a9', user_id: '1094471', display_name: '용사김' },
    { code: 'WELCOME2026', redeemed_at: addDays(kstToday(), -4) + 'T09:30:00+09:00', account_id: 'a3', user_id: '1093320', display_name: '마법사' },
  ] : [
    { code: 'A1B2-C3D4', redeemed_at: addDays(kstToday(), -2) + 'T20:15:00+09:00', account_id: 'a9', user_id: '1094471', display_name: '용사김' },
    { code: 'E5F6-G7H8', redeemed_at: addDays(kstToday(), -3) + 'T10:00:00+09:00', account_id: null, user_id: '109876543210987654321', display_name: null },
    { code: 'I9J0-K1L2', redeemed_at: null, account_id: null, user_id: null, display_name: null },
    // 표만 스크롤되는지 보려고 안 쓴 코드를 더 붙인다.
    ...Array.from({ length: 40 }, (_, i) => ({
      code: `M${String(i).padStart(3, '0')}-${String(i * 37 % 1000).padStart(3, '0')}X`,
      redeemed_at: null, account_id: null, user_id: null, display_name: null,
    })),
  ],
  'matchRewards.list': () => [
    {
      game_code: 'pvp_1v1', record_count: 1240, player_count: 380, pending_count: 4,
      last_reported_at: addDays(kstToday(), 0) + 'T12:40:00+09:00',
      config: { mode: 'competitive', updated_at: addDays(kstToday(), -2) + 'T15:00:00+09:00', updated_by: 'mock@local' },
    },
  ],
  // 우편 › 예약 목록 — 켜진 반복 발송 하나, 꺼진 예약 발송 하나. 아이템 키는 아이템 카탈로그와 같다.
  'mails.getSchedules': () => ({
    rows: [
      {
        id: 'ms1', schedule_type: 'repeat', target_mode: 'all', title: '매일 출석 보상', items: [{ key: 'gold', count: 1000 }], category: 'default',
        scheduled_at: null, repeat_time: '09:00:00', repeat_tz: 'Asia/Seoul', repeat_unit: 'day', repeat_dow: null, repeat_dom: null,
        next_run_at: addDays(kstToday(), 1) + 'T09:00:00+09:00', is_active: true, run_count: 12,
        created_by: MOCK_EMAIL, server_code: null, open_for_new: false,
      },
      {
        id: 'ms2', schedule_type: 'scheduled', target_mode: 'server', title: '점검 보상', items: [{ key: 'gem', count: 50 }], category: 'default',
        scheduled_at: addDays(kstToday(), 3) + 'T12:00:00+09:00', repeat_time: null, repeat_tz: null, repeat_unit: null, repeat_dow: null, repeat_dom: null,
        next_run_at: addDays(kstToday(), 3) + 'T12:00:00+09:00', is_active: false, run_count: 0,
        created_by: MOCK_EMAIL, server_code: 'KR', open_for_new: true,
      },
    ].map((r) => ({ ...r, is_active: scheduleActive.get(r.id) ?? r.is_active })),
  }),
  'mails.setScheduleActive': (_t, p) => {
    scheduleActive.set(String(p['id']), p['isActive'] === true)
    return null
  },
  // 순서가 정해진 키 셋 + 아직 순서를 안 정한 키 하나(맨 뒤, 키 이름 순). 설명이 없는 키도 하나 둔다.
  'withdrawals.list': () => withdrawalRows,
  'withdrawals.cancel': (_t, p) => {
    if (gameSettings.playnanoo) throw new Error('withdrawal_cancel_playnanoo')
    const row = withdrawalRows.find((r) => r.account_id === String(p['accountId'] ?? ''))
    if (!row) throw new Error('profile_not_found')
    if (Date.parse(row.withdrawn_at) <= Date.now()) throw new Error('withdrawal_not_scheduled')
    withdrawalRows = withdrawalRows.filter((r) => r !== row)
    const pl = PLAYERS.find((x) => x.account_id === row.account_id)
    if (pl) pl.withdrawn_at = null
    return { ok: true }
  },
  // 어떤 계정이든 지운다(마스터 전용). 가짜 데이터에서는 탈퇴 신청 목록에서만 빠진다.
  'withdrawals.deleteNow': (_t, p) => {
    if (gameSettings.playnanoo) throw new Error('withdrawal_delete_playnanoo')
    const id = String(p['accountId'] ?? '')
    withdrawalRows = withdrawalRows.filter((r) => r.account_id !== id)
    return { deleted: true }
  },
  'remoteConfig.list': () => ({ rows: remoteConfigRows }),
  'remoteConfig.setDescription': (_t, p) => {
    const key = String(p['key'] ?? '')
    if (!remoteConfigRows.some((r) => r.key === key)) throw new Error(`remote_config_key_not_found: ${key}`)
    const d = String(p['description'] ?? '').trim()
    if (d.length > 200) throw new Error('remote_config_description_too_long')
    remoteConfigRows = remoteConfigRows.map((r) => (r.key === key ? { ...r, description: d || null } : r))
    return null
  },
  'remoteConfig.reorder': (_t, p) => {
    const keys = Array.isArray(p['keys']) ? (p['keys'] as unknown[]).map(String) : []
    remoteConfigRows = remoteConfigRows.map((r) => {
      const i = keys.indexOf(r.key)
      return { ...r, sort_order: i < 0 ? r.sort_order : i + 1 }
    })
    return null
  },
  'remoteConfig.setFieldMeta': (_t, p) => {
    const key = String(p['key'] ?? '')
    if (!remoteConfigRows.some((r) => r.key === key)) throw new Error(`remote_config_key_not_found: ${key}`)
    const meta = p['meta']
    if (!Array.isArray(meta) || meta.length > 500 || meta.some((m) => typeof m?.path !== 'string'
      || String(m?.description ?? '').length > REMOTE_FIELD_DESCRIPTION_MAX || LINE_BREAK.test(String(m?.description ?? '')))) {
      throw new Error('remote_config_field_meta_invalid')
    }
    remoteConfigRows = remoteConfigRows.map((r) => (r.key === key ? { ...r, field_meta: meta.length ? (meta as MockRemoteConfig['field_meta']) : null } : r))
    return null
  },
  'remoteConfig.getOperatorValues': () => remoteConfigOperatorValues,
  'remoteConfig.setOperatorValue': (_t, p) => {
    const key = String(p['key'] ?? '')
    if (key !== 'game') throw new Error(`remote_config_key_not_found: ${key}`)
    const v = p['valueJson']
    if (v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)) {
      const { [key]: _gone, ...rest } = remoteConfigOperatorValues
      remoteConfigOperatorValues = rest
      return null
    }
    if (typeof v !== 'object' || Array.isArray(v)) throw new Error('remote_config_value_must_be_object')
    remoteConfigOperatorValues = { ...remoteConfigOperatorValues, [key]: { value_json: v as Record<string, unknown>, updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL } }
    return null
  },
  // 필드 하나 바꾸기·지우기 — 서버처럼 그 키의 대기 변경 하나에 전체 값을 쌓는다(없으면 라이브 값에서 시작).
  'remoteConfig.stageItem': (target, p) => stageConfigItem(target, String(p['key'] ?? ''), (v) => ({ ...v, [String(p['itemKey'] ?? '')]: p['itemValue'] })),
  'remoteConfig.stageItemDelete': (target, p) => stageConfigItem(target, String(p['key'] ?? ''), (v) => {
    const { [String(p['itemKey'] ?? '')]: _gone, ...rest } = v
    return rest
  }),
  'remoteConfig.stageDelete': (target, p) => {
    const drafts = draftsOf(target)
    const id = (drafts.at(-1)?.id ?? 0) + 1
    drafts.push({ id, feature: 'remote_config', action: 'delete', object_name: String(p['key'] ?? ''), params: {}, created_at: new Date().toISOString(), operator: MOCK_EMAIL })
    return { id }
  },
  // 서버 코드는 동시접속자 서버별 나눔(GLOBAL·KR)과 같다.
  'servers.list': () => [
    { id: 's1', server_code: 'GLOBAL', display_name: '글로벌', allow_transfers: true, is_default: true, player_count: 8421, created_at: addDays(kstToday(), -90) + 'T10:00:00+09:00' },
    { id: 's2', server_code: 'KR', display_name: '한국', allow_transfers: false, is_default: false, player_count: 4310, created_at: addDays(kstToday(), -60) + 'T10:00:00+09:00' },
  ],
  'bannedWords.list': () => [
    { kind: 'word', word: '바보', created_at: addDays(kstToday(), -10) + 'T11:00:00+09:00', created_by: MOCK_EMAIL },
    { kind: 'word', word: '광고', created_at: addDays(kstToday(), -3) + 'T15:20:00+09:00', created_by: MOCK_EMAIL },
    { kind: 'name', word: '운영자', created_at: addDays(kstToday(), -30) + 'T09:00:00+09:00', created_by: null },
  ],
  'jobs.list': () => cronJobs(),
  // 마스터(MOCK_EMAIL)는 목록에 나오지 않는다 — 화면 안내와 같게. 프로젝트마다 따로 바뀐다(트루베이스 구성원 삭제가 모든 프로젝트에서 뺀다).
  'operators.list': (target) => operatorsOf(target),
  'operators.upsert': (target, p) => {
    const email = String(p['email'] ?? '').trim().toLowerCase()
    const ops = operatorsOf(target)
    const found = ops.find((o) => o.email === email)
    if (found) found.disabled_at = null
    else ops.push({ email, display_name: String(p['displayName'] ?? ''), disabled_at: null, created_at: new Date().toISOString(), created_by: MOCK_EMAIL })
    return null
  },
  'operators.setDisabled': (target, p) => {
    const found = operatorsOf(target).find((o) => o.email === p['email'])
    if (!found) throw new Error('operator_not_found')
    found.disabled_at = p['disabled'] ? new Date().toISOString() : null
    return null
  },
  'operators.delete': (target, p) => {
    const ops = operatorsOf(target)
    const found = ops.find((o) => o.email === p['email'])
    if (!found) throw new Error('operator_not_found')
    if (!found.disabled_at) throw new Error('operator_not_disabled')
    mockOperators[target] = ops.filter((o) => o !== found)
    return null
  },
  // 쿠폰 코드는 쿠폰 목록의 '오픈 기념'과 같다.
  'players.coupons': () => [
    { code: 'WELCOME2026', kind: 'keyword', title: '오픈 기념', mail_id: 'm1', redeemed_at: addDays(kstToday(), -2) + 'T20:15:00+09:00' },
  ],
  // 초기화한 계정은 칸 목록의 기본값으로 보인다. 값은 아래 로그·되돌리기 미리보기의 "현재"와 같다.
  'userData.get': (_t, p) => (resetAccounts.has(String(p['accountId'])) ? SAVE_DEFAULTS : SAVE_VALUES),
  'userData.reset': (_t, p) => {
    resetAccounts.add(String(p['accountId']))
    return SAVE_DEFAULTS
  },
  // 로그는 바뀌기 전 값만 남는다 — 칸 이름은 플레이어 데이터 칸 목록과 같다.
  'userData.logs': (_t, p) => [
    ...(resetAccounts.has(String(p['accountId']))
      ? [{ id: 3, diff: SAVE_VALUES, source: 'admin:' + MOCK_EMAIL, created_at: new Date().toISOString() }]
      : []),
    { id: 2, diff: { level: 11, gold: 4800 }, source: 'client', created_at: addDays(kstToday(), 0) + 'T09:12:00+09:00' },
    { id: 1, diff: { inventory: { gem: 40 } }, source: 'admin', created_at: addDays(kstToday(), -1) + 'T18:40:00+09:00' },
  ],
  'userData.getRestorePreview': () => [
    { column: 'level', data_type: 'integer', current: 12, restored: 11 },
  ],
  'purchases.list': (_t, p) => purchaseList(p),
  // 구글은 옛 결제 재확인 결과가 붙은 정상 완료, 애플은 받은 알림 있음.
  'purchases.getRefundStatus': () => ({
    rows: [
      { store: 'google_play', last_started_at: addDays(kstToday(), 0) + 'T13:00:02+09:00', last_finished_at: addDays(kstToday(), 0) + 'T13:00:19+09:00',
        last_ok: true, last_message: '시험 결제 확인 12건(그중 시험 3건), 구글이 답하지 않은 2건', last_marked: 1 },
      { store: 'apple_app_store', last_started_at: addDays(kstToday(), -2) + 'T04:11:40+09:00', last_finished_at: addDays(kstToday(), -2) + 'T04:11:40+09:00',
        last_ok: true, last_message: null, last_marked: 1 },
      { store: 'price_sync', last_started_at: addDays(kstToday(), 0) + 'T13:30:01+09:00', last_finished_at: addDays(kstToday(), 0) + 'T13:30:06+09:00',
        last_ok: true, last_message: '환율 170개 통화 / 애플 결제 금액 확인 1건 / 원화 환산 1건', last_marked: 1 },
    ],
  }),
  'purchases.syncRefunds': () => ({ skipped: 'recently_run' }),
  // 설정 › 우편·친구·매치 로비 — 저장하면 받은 값을 그대로 돌려준다(새로 고치면 처음 값으로 돌아간다).
  'mails.settingsGet': () => ({ expired_retention_days: 3, updated_at: null, updated_by: null }),
  'mails.settingsUpdate': (_t, p) => ({ expired_retention_days: p['expiredRetentionDays'], updated_at: new Date().toISOString(), updated_by: 'mock@local' }),
  // 친구는 탈퇴 안 한 플레이어를 원으로 세워 양옆과 맺는다 — 내 친구 목록에 있는 사람의 목록에도 내가 있고, 받은 요청은 상대의 보낸 요청과 맞는다.
  'friends.overview': (_t, p) => {
    const ring = PLAYERS.filter((x) => !x.withdrawn_at)
    const i = ring.findIndex((x) => x.account_id === p['accountId'])
    const at = (d: number) => ring[(i + d + ring.length) % ring.length]!
    const me = PLAYERS.find((x) => x.account_id === p['accountId'])
    const friends = i < 0 ? [] : [at(-1), at(1)].map((x, n) => ({ account_id: x.account_id, display_name: x.display_name, since: `2026-10-${String(10 + n).padStart(2, '0')}T09:00:00+09:00` }))
    return {
      account_id: p['accountId'],
      display_name: me?.display_name ?? '',
      friend_count: friends.length,
      max_friends: 100,
      friends,
      incoming: i < 0 ? [] : [{ request_id: `req-${at(2).account_id}-${at(0).account_id}`, account_id: at(2).account_id, display_name: at(2).display_name, created_at: '2026-11-01T12:00:00+09:00' }],
      outgoing: i < 0 ? [] : [{ request_id: `req-${at(0).account_id}-${at(-2).account_id}`, account_id: at(-2).account_id, display_name: at(-2).display_name, created_at: '2026-11-01T12:00:00+09:00' }],
    }
  },
  'reports.list': (_t, p) => {
    const status = String(p['status'] ?? 'open')
    if (!['open', 'resolved', 'dismissed', 'all'].includes(status)) throw new Error('알 수 없는 처리 상태입니다.')
    const acc = String(p['accountId'] ?? '')
    const asReporter = p['role'] === 'reporter'
    const page = typeof p['page'] === 'number' && p['page'] > 0 ? p['page'] : 1
    const pageSize = Number(p['pageSize'] ?? 30)
    const all = playerReports
      .filter((x) => status === 'all' || x.status === status)
      .filter((x) => !acc || (asReporter ? x.reporter_account_id === acc : x.target_account_id === acc))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    return { rows: all.slice((page - 1) * pageSize, page * pageSize).map(reportView), total: all.length, pageSize }
  },
  'reports.getTargets': (_t, p) => {
    const days = typeof p['days'] === 'number' ? p['days'] : 30
    const since = Date.now() - days * 86400_000
    const recent = playerReports.filter((x) => Date.parse(x.created_at) > since)
    const rows = [...new Set(recent.map((x) => x.target_account_id))].map((acc) => {
      const mine = recent.filter((x) => x.target_account_id === acc)
      return {
        target_account_id: acc, target_user_id: mine[0]!.target_user_id, target_display_name: playerNameOf(acc) ?? '',
        total: mine.length, open: mine.filter((x) => x.status === 'open').length,
        reporters: new Set(mine.map((x) => x.reporter_account_id)).size,
        last_at: mine.map((x) => x.created_at).sort().at(-1)!, by_reason: countReasons(mine),
      }
    }).sort((a, b) => b.open - a.open || b.total - a.total || b.last_at.localeCompare(a.last_at))
    return { rows }
  },
  'reports.setStatus': (_t, p) => {
    const status = String(p['status'] ?? '')
    if (!['open', 'resolved', 'dismissed'].includes(status)) throw new Error('알 수 없는 처리 상태입니다.')
    const ids = new Set(Array.isArray(p['ids']) ? p['ids'].map(String) : [])
    if (ids.size === 0) throw new Error('처리할 신고를 고르세요.')
    const note = String(p['note'] ?? '').trim() || null
    let updated = 0
    for (const x of playerReports) {
      if (!ids.has(x.id)) continue
      x.status = status as MockReport['status']
      x.handled_at = status === 'open' ? null : new Date().toISOString()
      x.handled_by = status === 'open' ? null : MOCK_EMAIL
      x.handled_note = status === 'open' ? null : note
      updated++
    }
    return { updated }
  },
  'reports.getReasons': () => {
    const counts = countReasons(playerReports)
    const codes = new Set([...reasonLabels.keys(), ...Object.keys(counts)])
    const rows = [...codes].map((code) => ({ code, label: reasonLabels.get(code) ?? null, count: counts[code] ?? 0 }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    return { rows }
  },
  'purchaseProducts.list': () => ({
    rows: [
      ...[...purchaseProducts.values()].map((x) => ({ ...x, configured: true, recent_count: PRODUCT_RECENT[x.product_id] ?? 0 })),
      ...Object.keys(PRODUCT_RECENT).filter((id) => !purchaseProducts.has(id)).map((id) => ({
        product_id: id, configured: false, title: null, content: null, localized: null, items: null, updated_at: null, updated_by: null, recent_count: PRODUCT_RECENT[id] ?? 0,
      })),
    ].sort((a, b) => b.recent_count - a.recent_count || a.product_id.localeCompare(b.product_id)),
  }),
  'purchaseProducts.set': (t, p) => {
    const id = String(p['productId'] ?? '').trim()
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(id)) throw new Error('상품 ID가 올바르지 않습니다.')
    const title = String(p['title'] ?? '').trim()
    if (!title) throw new Error('제목을 넣어 주세요.')
    const items = Array.isArray(p['items']) ? (p['items'] as { key: string; count: number }[]) : []
    const unknown = items.find((it) => !gameItemsOf(t).some((g) => g.key === it.key))
    if (unknown) throw new Error(`아이템 카탈로그에 없는 아이템입니다: ${unknown.key}`)
    purchaseProducts.set(id, {
      product_id: id, title, content: String(p['content'] ?? ''), localized: (p['localized'] as MockProduct['localized']) ?? null,
      items,
      updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL,
    })
    return null
  },
  'purchaseProducts.delete': (_t, p) => { purchaseProducts.delete(String(p['productId'] ?? '')); return null },
  'reports.setReasonLabel': (_t, p) => {
    const code = String(p['code'] ?? '').trim()
    if (!code) throw new Error('사유 코드가 올바르지 않습니다.')
    const label = String(p['label'] ?? '').trim()
    if (label.length > 40) throw new Error('이름은 40자까지입니다.')
    if (label) reasonLabels.set(code, label); else reasonLabels.delete(code)
    return null
  },
  'reports.getPlayerSummary': (_t, p) => {
    const acc = String(p['accountId'] ?? '')
    const received = playerReports.filter((x) => x.target_account_id === acc)
    return {
      reports_received: received.length,
      reports_received_open: received.filter((x) => x.status === 'open').length,
      reports_by_reason: countReasons(received),
      reports_sent: playerReports.filter((x) => x.reporter_account_id === acc).length,
      blocking: playerBlocks.filter(([by]) => by === acc).length,
      blocked_by: playerBlocks.filter(([, who]) => who === acc).length,
    }
  },
  'friends.settingsGet': () => ({ max_friends: 100, max_pending_sent: 50, request_cooldown_seconds: 3, updated_at: null, updated_by: null }),
  'friends.settingsUpdate': (_t, p) => ({
    max_friends: p['maxFriends'], max_pending_sent: p['maxPendingSent'], request_cooldown_seconds: p['requestCooldownSeconds'],
    updated_at: new Date().toISOString(), updated_by: 'mock@local',
  }),
  'matchLobby.settingsGet': () => ({ max_pending_invites_received: 20, invite_cooldown_seconds: 3, lobby_expire_minutes: 30, updated_at: null, updated_by: null }),
  'matchLobby.settingsUpdate': (_t, p) => ({
    max_pending_invites_received: p['maxPendingInvitesReceived'], invite_cooldown_seconds: p['inviteCooldownSeconds'],
    lobby_expire_minutes: p['lobbyExpireMinutes'], updated_at: new Date().toISOString(), updated_by: 'mock@local',
  }),
  'appGate.get': () => appGateView(),
  'appGate.update': (_t, p) => {
    // 서버처럼 꼴을 보고 거절한다 — 화면이 사유를 한국어로 바꾸는지 확인할 수 있게.
    const s = (k: string) => (typeof p[k] === 'string' && p[k].trim() ? p[k].trim() : null)
    const version = /^[0-9]+(\.[0-9]+){0,3}$/
    const android = s('androidMinVersion')
    const ios = s('iosMinVersion')
    if ((android && !version.test(android)) || (ios && !version.test(ios))) throw new Error('app_version_invalid')
    const start = s('maintenanceStartsAt')
    const end = s('maintenanceEndsAt')
    if (start && end && Date.parse(end) <= Date.parse(start)) throw new Error('maintenance_time_invalid')
    const expected = s('expectedUpdatedAt')
    if (expected && expected !== appGate.updated_at) throw new Error('app_gate_conflict')
    const loc = p['maintenanceLocalized']
    appGate = {
      android_min_version: android, ios_min_version: ios,
      android_store_url: s('androidStoreUrl'), ios_store_url: s('iosStoreUrl'),
      maintenance_enabled: p['maintenanceEnabled'] === true, maintenance_starts_at: start, maintenance_ends_at: end,
      maintenance_message: s('maintenanceMessage') ?? '',
      maintenance_localized: loc && typeof loc === 'object' ? loc as Record<string, string> : {},
      updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL,
    }
    return appGateView()
  },
  // 지운 수만 돌려준다 — 다른 화면의 가짜 데이터까지 비우면 미리보기에서 나머지 화면을 볼 수 없다.
  'players.resetAll': (target, p) => {
    if (gameSettings.playnanoo) throw new Error('reset_all_playnanoo')
    if (p['projectName'] !== (mockLook(target).display_name ?? UNNAMED_PROJECT)) throw new Error('reset_all_name_mismatch')
    if (!appGateView().maintenance_active) throw new Error('reset_all_requires_maintenance')
    // 두 번 나갔는지 보려고 센다 — 브라우저 콘솔에서 __mockResetCalls.
    const g = globalThis as { __mockResetCalls?: number }
    g.__mockResetCalls = (g.__mockResetCalls ?? 0) + 1
    return {
      deleted: { user_profiles: 1284, user_data: 1279, mails: 15320, display_names: 1102, leaderboard_scores: 3410, 'auth.users': 1290, 'mail_batches.open_until': 2 },
      by: MOCK_EMAIL, at: new Date().toISOString(),
    }
  },
  'operatorAccounts.list': () => operatorAccounts,
  'operatorAccounts.set': (_t, p) => {
    const id = String(p['userId'] ?? '').trim()
    // 가짜 플레이어는 유저 ID 가 10 으로 시작한다.
    if (!/^10\d+$/.test(id)) throw new Error('operator_user_not_found')
    const now = new Date().toISOString()
    const flags = {
      maintenance_bypass: p['maintenanceBypass'] === true, version_bypass: p['versionBypass'] === true,
      hide_from_stats: p['hideFromStats'] === true, config_preview: p['configPreview'] === true, test_recipient: p['testRecipient'] === true,
    }
    const note = String(p['note'] ?? '').slice(0, 100)
    const old = operatorAccounts.find((o) => o.user_id === id)
    operatorAccounts = old
      ? operatorAccounts.map((o) => (o === old ? { ...o, ...flags, note, updated_at: now } : o))
      : [...operatorAccounts, { user_id: id, note, account_id: null, display_name: null, ...flags, created_at: now, created_by: MOCK_EMAIL, updated_at: now }]
    return null
  },
  'operatorAccounts.remove': (_t, p) => {
    operatorAccounts = operatorAccounts.filter((o) => o.user_id !== p['userId'])
    return null
  },
  'requestLimit.settingsGet': () => requestLimitSettings,
  'requestLimit.settingsUpdate': (_t, p) => {
    requestLimitSettings = {
      enabled: p['enabled'] === true, window_seconds: Number(p['windowSeconds']), max_requests: Number(p['maxRequests']),
      block_minutes: Number(p['blockMinutes']), updated_at: new Date().toISOString(), updated_by: MOCK_EMAIL,
    }
    if (!requestLimitSettings.enabled) requestLimitBlocks = []
    return requestLimitSettings
  },
  'requestLimit.list': () => requestLimitBlocks,
  'requestLimit.unblock': (_t, p) => {
    requestLimitBlocks = requestLimitBlocks.filter((b) => b.key !== p['key'])
    return null
  },
  'game.settingsGet': () => gameSettings,
  'game.settingsUpdate': (_t, p) => {
    // 서버처럼 넘긴 값만 바꾸고, 언어는 꼴이 틀리면 거절한다.
    const tz = typeof p['timeZone'] === 'string' && p['timeZone'].trim() ? p['timeZone'].trim() : null
    const lang = typeof p['defaultLanguage'] === 'string' && p['defaultLanguage'].trim() ? p['defaultLanguage'].trim() : null
    const delay = p['withdrawalDelayDays'] == null || p['withdrawalDelayDays'] === '' ? null : Number(p['withdrawalDelayDays'])
    const guest = p['guestInactiveDays'] == null || p['guestInactiveDays'] === '' ? null : Number(p['guestInactiveDays'])
    const web = typeof p['webWithdrawal'] === 'boolean' ? p['webWithdrawal'] : null
    const nanoo = typeof p['playnanoo'] === 'boolean' ? p['playnanoo'] : null
    if (!tz && !lang && delay === null && guest === null && web === null && nanoo === null) throw new Error('바꿀 설정 값이 필요합니다.')
    if (guest !== null && (!Number.isInteger(guest) || (guest !== 0 && (guest < 30 || guest > 3650)))) {
      throw new Error(`game_guest_inactive_days_invalid: ${guest}`)
    }
    if (lang && !/^[a-z]{2}(-[A-Z]{2})?$/.test(lang)) throw new Error(`game_default_language_invalid: ${lang}`)
    if (delay !== null && (!Number.isInteger(delay) || delay < 1 || delay > 90)) throw new Error(`game_withdrawal_delay_invalid: ${delay}`)
    const days = delay ?? gameSettings.withdrawal_delay_days
    gameSettings = {
      ...gameSettings,
      time_zone: tz ?? gameSettings.time_zone,
      default_language: lang ?? gameSettings.default_language,
      withdrawal_delay_days: days,
      guest_inactive_days: guest ?? gameSettings.guest_inactive_days,
      web_withdrawal: web ?? gameSettings.web_withdrawal,
      playnanoo: nanoo ?? gameSettings.playnanoo,
      example_deadline: addDays(kstToday(), days + 1) + 'T00:00:00+09:00',
      updated_at: new Date().toISOString(), updated_by: 'mock@local',
    }
    return { ...gameSettings }
  },
}

const mockFail = new Set<string>()
;(globalThis as { __mockFail?: Set<string> }).__mockFail = mockFail

// 서버가 시각 정렬(order·sortKey)을 받는 목록 — 정렬할 칸. 가짜 목록은 한 쪽 안에서만 정렬한다(실제 서버는 전체 기준).
const MOCK_SORT: Record<string, (p: Record<string, unknown>) => string | null> = {
  'aiPending.list': () => 'requested_at',
  'audit.list': () => 'created_at',
  'dataLogs.list': () => 'created_at',
  'matchLobby.list': () => 'created_at',
  'mails.getBatches': () => 'created_at',
  'mails.getRecords': (p) => (p['sortKey'] === 'expires' ? 'expires_at' : 'created_at'),
  'reports.list': () => 'created_at',
  'support.list': () => 'last_message_at',
  'dataManagement.searchPlayers': () => 'updated_at',
  'leaderboard.scores': (p) => (p['sortKey'] === 'achieved' ? 'score_achieved_at' : null),
  'matchRecords.player': () => 'reported_at',
  'players.list': (p) => (p['sortKey'] === 'created' ? 'created_at' : 'last_activity_at'),
}

function sortMockRows(action: string, p: Record<string, unknown>, res: unknown): unknown {
  const field = (p['order'] === 'asc' || p['order'] === 'desc') ? MOCK_SORT[action]?.(p) : null
  const rows = (res as { rows?: unknown } | null)?.rows
  if (!field || !Array.isArray(rows)) return res
  const sign = p['order'] === 'asc' ? 1 : -1
  const val = (r: unknown) => (r as Record<string, unknown>)[field] as string | null | undefined
  const sorted = [...rows].sort((a, b) => {
    const x = val(a), y = val(b)
    if (!x || !y) return !x ? (!y ? 0 : 1) : -1
    return (x < y ? -1 : x > y ? 1 : 0) * sign
  })
  return { ...(res as object), rows: sorted }
}

// 화면이 고른 줄 수(pageSize)대로 한 쪽을 잘라 준다 — 핸들러가 이미 잘랐으면(rows < total) 건드리지 않는다.
function pageMockRows(p: Record<string, unknown>, res: unknown): unknown {
  const size = p['pageSize']
  const r = res as { rows?: unknown; total?: unknown; pageSize?: unknown } | null
  if (typeof size !== 'number' || !r || !Array.isArray(r.rows) || typeof r.total !== 'number' || !('pageSize' in r)) return res
  if (r.rows.length !== r.total) return { ...r, pageSize: size }
  const page = Math.max(1, Number(p['page'] ?? 1))
  return { ...r, rows: r.rows.slice((page - 1) * size, page * size), pageSize: size }
}

export async function mockAdmin<T>(target: ProjectTarget, action: string, params: Record<string, unknown>): Promise<T> {
  // 실제 요청처럼 아주 잠깐 기다린다 — 불러오는 중 표시가 깜빡이는지도 볼 수 있게.
  await new Promise((r) => setTimeout(r, 150))
  // 불러오기 실패 화면을 볼 때 — 브라우저 콘솔에서 __mockFail.add('operatorAccounts.list').
  if (mockFail.has(action)) throw new Error('가짜 실패')
  const handler = HANDLERS[action]
  if (handler) return pageMockRows(params, sortMockRows(action, params, handler(target, params))) as T
  // 모르는 조회는 빈 목록, 변경 요청은 성공으로 답한다. 화면이 깨지지 않고 "비어 있음"으로 보이게 하려는 것.
  return { rows: [], total: 0, pageSize: 50 } as T
}

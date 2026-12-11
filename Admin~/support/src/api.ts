// support-api 엣지 함수 호출. 주소의 ?p=<프로젝트 ref> 로 어느 게임인지, 접속 표로 누구인지 받는다.
// 접속 표는 둘 중 하나로 얻는다 — 게임 안 창은 SDK 가 본인 확인 뒤 주소의 #t= 로 넘기고, 브라우저로 연 창은
// 구글·애플로 로그인해 web.login 으로 받는다. 주소 기록에 남지 않게 읽자마자 지우고 이 창의 저장 공간에만 둔다.
// 받는 게임은 운영 콘솔의 게임 목록(projectTarget)뿐이다 — 아무 프로젝트나 받으면 남이 자기 서버를 물린 링크로
// 공식 주소에서 가짜 고객센터를 보여 줄 수 있다. 게임을 추가할 때는 콘솔과 같은 곳만 고치면 된다.
import { PROJECTS } from '../../src/lib/projectTarget'

const ALLOWED_REFS = new Set(
  PROJECTS.map((p) => /^https:\/\/([a-z0-9]{20})\.supabase\.co/.exec(p.url)?.[1]).filter((r): r is string => !!r),
)

export type Status = 'open' | 'answered' | 'closed'
export type Attachment = { path: string; url: string | null }
export type TicketSummary = {
  id: string; status: Status; unread: boolean; category: string | null; preview: string | null
  created_at: string; last_message_at: string
}
export type Message = { id: number; sender: 'player' | 'admin'; body: string; attachments: Attachment[]; created_at: string }
export type Ticket = { id: string; status: Status; category: string | null; created_at: string; messages: Message[] }
export type Category = { id: number; name: string }
export type Faq = { id: number; category_id: number | null; question: string; answer: string }
// google_client_id·apple_services_id 는 게임 밖 로그인 단추의 ID. 비어 있으면 그 단추를 보이지 않는다.
export type Look = {
  name: string | null; color: string | null; icon: string | null
  google_client_id?: string | null; apple_services_id?: string | null
  // 이 일수 동안 접속이 없는 게스트 계정은 서버가 지운다. 0·null 이면 지우지 않는다(옛 서버는 안 보낸다).
  guest_inactive_days?: number | null
  // 계정 삭제를 요청한 뒤 실제로 지우기까지의 일수(운영 콘솔 설정). 옛 서버는 안 보낸다 — 화면은 7로 본다.
  withdrawal_delay_days?: number | null
  // false 면 이 프로젝트는 웹에서 계정 삭제를 받지 않는다(게임 설정에서만). 옛 서버는 안 보낸다 — 받는 것으로 본다.
  web_withdrawal?: boolean | null
}
export type Withdrawal = { scheduled_at: string | null }
export type LegalKind = 'privacy' | 'terms'
// current 는 지금 시행 중인 버전(version 을 주면 그 버전), upcoming 은 게시했지만 시행 전인 버전, versions 는 시행된 버전(최신 먼저).
export type Legal = {
  current: { version: number; effective_date: string; body: string } | null
  upcoming: { version: number; effective_date: string } | null
  versions: { version: number; effective_date: string }[]
}
// email 은 브라우저로 연 창에서만 온다. 메일이 없는 계정이면 비어 있다.
export type Me = { banned: boolean; lang: string; email?: string | null }
export type Provider = 'google' | 'apple'
export type Login = { banned: boolean; lang: string }

export class ApiError extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

// signedIn — 접속 표가 있음. viaWeb — 그 표를 이 창에서 로그인해 받았음(로그아웃 단추를 보인다).
export interface SupportApi {
  readonly signedIn: boolean
  readonly viaWeb: boolean
  look(): Promise<Look>
  faqs(lang: string): Promise<Faq[]>
  login(provider: Provider, idToken: string, nonce: string, lang: string): Promise<Login>
  logout(): void
  me(): Promise<Me>
  categories(lang: string): Promise<Category[]>
  tickets(lang: string): Promise<TicketSummary[]>
  ticket(id: string, lang: string): Promise<Ticket>
  create(categoryId: number, body: string, attachments: string[]): Promise<string>
  reply(ticketId: string, body: string, attachments: string[]): Promise<void>
  upload(contentType: string, base64: string): Promise<Attachment>
  coupon(code: string): Promise<void>
  withdrawalStatus(): Promise<Withdrawal>
  withdrawalRequest(): Promise<Withdrawal>
  withdrawalCancel(): Promise<void>
  legal(kind: LegalKind, lang: string, version?: number): Promise<Legal>
}

const TOKEN_KEY = 'tb_support_token'
const WEB_KEY = 'tb_support_web'

function session(): Storage | null {
  try { return sessionStorage } catch { return null }
}

function readToken(): string | null {
  const hash = new URLSearchParams(location.hash.slice(1))
  const fromHash = hash.get('t')
  if (fromHash) {
    history.replaceState(null, '', location.pathname + location.search)
    try {
      session()?.setItem(TOKEN_KEY, fromHash)
      session()?.removeItem(WEB_KEY)
    } catch { /* 저장이 막힌 창이면 이번 화면에서만 쓴다 */ }
    return fromHash
  }
  try { return session()?.getItem(TOKEN_KEY) ?? null } catch { return null }
}

export type Game = { ref: string; name: string; color: string | null; icon: string | null; href: string }

/**
 * 주소에 ?p= 가 없을 때(스토어 「웹사이트」로 들어온 사람) 보일 게임 목록. 이름이 없는 프로젝트(대기 중)는 뺀다.
 * 하나도 못 받았는데 실패한 곳이 있으면 "게임 없음"이 아니라 통신 오류로 던진다.
 */
export async function listGames(): Promise<Game[]> {
  let failed = false
  const games = await Promise.all([...ALLOWED_REFS].map(async (ref): Promise<Game | null> => {
    try {
      const res = await fetch(`https://${ref}.supabase.co/functions/v1/support-api`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'look' }),
      })
      const json = await res.json() as { ok?: boolean; data?: Look }
      if (!json.ok) { failed = true; return null }
      const look = json.data
      return look?.name ? { ref, name: look.name, color: look.color, icon: look.icon, href: `?p=${ref}` } : null
    } catch { failed = true; return null }
  }))
  const shown = games.filter((g): g is Game => !!g)
  if (shown.length === 0 && failed) throw new ApiError('network_error')
  return shown
}

export function createApi(): SupportApi | null {
  const params = new URLSearchParams(location.search)
  const ref = params.get('p') ?? ''
  if (!ALLOWED_REFS.has(ref)) return null
  const url = `https://${ref}.supabase.co/functions/v1/support-api`
  let token = readToken()
  let viaWeb = (() => { try { return !!token && session()?.getItem(WEB_KEY) === '1' } catch { return false } })()

  const call = async <T>(action: string, body: Record<string, unknown> = {}, auth = true): Promise<T> => {
    if (auth && !token) throw new ApiError('support_session_missing')
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Support ${token}` } : {}) },
        body: JSON.stringify({ action, ...body }),
      })
    } catch {
      throw new ApiError('network_error')
    }
    const json = await res.json().catch(() => null) as { ok?: boolean; data?: T; reason?: string } | null
    if (!json?.ok) throw new ApiError(json?.reason ?? 'server_error')
    return json.data as T
  }

  return {
    get signedIn() { return !!token },
    get viaWeb() { return viaWeb },
    look: () => call<Look>('look', {}, false),
    faqs: (lang) => call<Faq[]>('faqs', { lang }, false),
    login: async (provider, idToken, nonce, lang) => {
      const r = await call<Login & { token: string }>('web.login', { provider, id_token: idToken, nonce, lang }, false)
      token = r.token
      viaWeb = true
      try {
        session()?.setItem(TOKEN_KEY, r.token)
        session()?.setItem(WEB_KEY, '1')
      } catch { /* 저장이 막힌 창이면 이번 화면에서만 */ }
      return { banned: r.banned, lang: r.lang }
    },
    logout: () => {
      token = null
      viaWeb = false
      try {
        session()?.removeItem(TOKEN_KEY)
        session()?.removeItem(WEB_KEY)
      } catch { /* 저장이 막힌 창 */ }
    },
    me: () => call<Me>('me'),
    categories: (lang) => call<Category[]>('categories.public', { lang }, false),
    tickets: (lang) => call<TicketSummary[]>('tickets', { lang }),
    ticket: (id, lang) => call<Ticket>('ticket', { ticket_id: id, lang }),
    create: async (categoryId, body, attachments) =>
      (await call<{ id: string }>('create', { category_id: categoryId, body, attachments })).id,
    reply: async (ticketId, body, attachments) => { await call('reply', { ticket_id: ticketId, body, attachments }) },
    upload: (contentType, data) => call<Attachment>('upload', { content_type: contentType, data }),
    coupon: async (code) => { await call('coupon', { code }) },
    withdrawalStatus: () => call<Withdrawal>('withdrawal.status'),
    withdrawalRequest: () => call<Withdrawal>('withdrawal.request'),
    withdrawalCancel: async () => { await call('withdrawal.cancel') },
    legal: (kind, lang, version) => call<Legal>('legal', { kind, lang, ...(version != null ? { version } : {}) }, false),
  }
}

/** 게임 안 창이면 닫기 단추가 이 주소로 간다 — SDK 의 웹뷰가 가로채 창을 닫는다. */
export const CLOSE_URL = 'truebase-support://close'

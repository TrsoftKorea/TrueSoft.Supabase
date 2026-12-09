// 트루베이스 저장소(Cloudflare Pages 함수)의 공용 부분 — 초대 저장소(/hub)와 AI 연결(/mcp·/oauth/*)이 함께 쓴다.
// functions 폴더 밖에 두어 주소로 열리지 않는다.

export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}
export interface D1Database {
  prepare(query: string): D1Stmt
  batch(statements: D1Stmt[]): Promise<unknown>
}
export interface Env {
  HUB_DB: D1Database
  GOOGLE_CLIENT_ID: string
  MASTER_EMAILS?: string
}
export type Ctx = { request: Request; env: Env }

export class HubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = CORS) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } })

// ── 저장소 준비 ─────────────────────────────────────────────────────────────────
// 표와 서명 비밀값을 처음 요청 때 만든다 — 저장소를 만든 뒤 따로 돌릴 설치 단계가 없게.
let ready: Promise<void> | null = null
export function ensureSchema(db: D1Database): Promise<void> {
  ready ??= (async () => {
    await db.batch([
      db.prepare(`create table if not exists invites (
        email text primary key,
        display_name text not null default '',
        invited_by text,
        invited_at text not null
      )`),
      db.prepare('create table if not exists meta (key text primary key, value text not null)'),
      // 구글 계정이 없는 구성원의 비밀번호. 해시만 둔다. 바꾼 시각보다 먼저 받은 표는 무효다(verifyToken).
      // must_change 1 = 마스터가 초기화한 임시 비밀번호 — 본인이 새로 정하기 전에는 비밀번호 바꾸기만 된다.
      db.prepare(`create table if not exists passwords (
        email text primary key,
        password_hash text not null,
        updated_at text not null,
        updated_by text,
        must_change integer not null default 0
      )`),
      // 이 시각보다 먼저 받은 표는 무효다(verifyToken). 초대를 지우면 비밀번호 행도 지워지므로 끊는 시각을 따로 둔다 —
      // 그 행에만 두면 다시 초대했을 때 지우기 전에 받은 표가 되살아난다.
      db.prepare('create table if not exists token_cutoffs (email text primary key, cut_at text not null)'),
      // 비밀번호 로그인 시도 수(성공하면 지운다). email 칸은 세는 단위다 — 이메일 하나 또는 "이메일 접속주소"(loginKeys).
      db.prepare(`create table if not exists login_failures (
        email text primary key,
        count integer not null,
        window_start text not null,
        locked_until text
      )`),
      // ── AI 연결(OAuth) ── 토큰·코드는 해시만 둔다.
      // 등록한 앱(Claude 등). 돌아오는 주소는 허용한 꼴만 받는다(oauth.ts 의 allowedRedirect).
      db.prepare(`create table if not exists oauth_clients (
        client_id text primary key,
        client_name text not null default '',
        redirect_uris text not null,
        created_at text not null
      )`),
      // 로그인 뒤 동의하면 나오는 1회용 코드(10분).
      db.prepare(`create table if not exists oauth_codes (
        code_hash text primary key,
        client_id text not null,
        email text not null,
        redirect_uri text not null,
        code_challenge text not null,
        resource text not null,
        scope text not null default '',
        expires_at text not null,
        used_at text
      )`),
      // 연결 하나 = 운영자 한 명이 앱 하나에 준 동의. 끊으면(revoked_at) 그 연결의 토큰이 모두 무효다.
      db.prepare(`create table if not exists oauth_grants (
        id text primary key,
        email text not null,
        client_id text not null,
        client_name text not null default '',
        created_at text not null,
        last_used_at text,
        revoked_at text
      )`),
      db.prepare('create index if not exists oauth_grants_email on oauth_grants (email)'),
      // 접근 토큰(1시간)·갱신 토큰(30일, 쓰면 새것으로 바뀐다).
      db.prepare(`create table if not exists oauth_tokens (
        token_hash text primary key,
        grant_id text not null,
        kind text not null,
        expires_at text not null,
        used_at text
      )`),
      db.prepare('create index if not exists oauth_tokens_grant on oauth_tokens (grant_id)'),
    ])
    // must_change 가 생기기 전에 만든 표에 칸을 더한다.
    const { results: cols } = await db.prepare('pragma table_info(passwords)').all<{ name: string }>()
    if (!cols.some((c) => c.name === 'must_change')) {
      await db.prepare('alter table passwords add column must_change integer not null default 0').run()
    }
  })().catch((e) => {
    ready = null // 실패는 기억하지 않는다 — 다음 요청이 다시 시도한다.
    throw e
  })
  return ready
}

let secretCache: CryptoKey | null = null
async function signingKey(db: D1Database): Promise<CryptoKey> {
  if (secretCache) return secretCache
  const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
  await db.prepare("insert or ignore into meta (key, value) values ('token_secret', ?)").bind(fresh).run()
  const row = await db.prepare("select value from meta where key = 'token_secret'").first<{ value: string }>()
  if (!row) throw new HubError('저장소를 준비하지 못했습니다.', 503)
  secretCache = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(row.value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  )
  return secretCache
}

// ── 표(JWT) ─────────────────────────────────────────────────────────────────────
export const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const encodeJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)))

const TOKEN_TTL_SECONDS = 7 * 24 * 3600
// 임시 비밀번호로 받은 표(pwc)는 비밀번호 바꾸기에만 쓴다 — 다른 요청과 프로젝트 로그인에는 안 통한다.
const PENDING_TOKEN_TTL_SECONDS = 30 * 60

export async function issueToken(db: D1Database, email: string, pending = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = pending
    ? { email, iat: now, exp: now + PENDING_TOKEN_TTL_SECONDS, aud: 'truebase-hub', pwc: true }
    : { email, iat: now, exp: now + TOKEN_TTL_SECONDS, aud: 'truebase-hub' }
  const head = `${encodeJson({ alg: 'HS256', typ: 'JWT' })}.${encodeJson(claims)}`
  const sig = await crypto.subtle.sign('HMAC', await signingKey(db), new TextEncoder().encode(head))
  return `${head}.${b64url(new Uint8Array(sig))}`
}

/** 이 이메일의 표를 끊는 시각(비밀번호 바꾼 때·초대를 지운 때 중 늦은 것). 없으면 null. */
export async function cutoffOf(db: D1Database, email: string): Promise<string | null> {
  const cut = await db
    .prepare(`select max(t) as t from (select updated_at as t from passwords where email = ?1
                                       union all select cut_at from token_cutoffs where email = ?1)`)
    .bind(email)
    .first<{ t: string | null }>()
  return cut?.t ?? null
}

export async function verifyToken(db: D1Database, token: string, allowPending = false): Promise<string | null> {
  const [h, p, s] = token.split('.')
  if (!h || !p || !s) return null
  try {
    const ok = await crypto.subtle.verify('HMAC', await signingKey(db), fromB64url(s), new TextEncoder().encode(`${h}.${p}`))
    if (!ok) return null
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(p))) as {
      email?: unknown; exp?: unknown; aud?: unknown; iat?: unknown; pwc?: unknown
    }
    if (payload.aud !== 'truebase-hub' || typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) return null
    if (typeof payload.email !== 'string' || typeof payload.iat !== 'number') return null
    if (payload.pwc === true && !allowPending) return null
    // 비밀번호를 바꾸거나 초대를 지우면 그 전에 받은 표를 끊는다 — 유출이 의심돼 바꿨을 때 남의 로그인을 바로 막으려는 것이다.
    // 발급 시각은 초까지만 있어 초로 맞춘다(바꾼 바로 그 초에 다시 로그인한 표까지 끊지 않게).
    const cut = await cutoffOf(db, payload.email)
    if (cut && payload.iat < Math.floor(Date.parse(cut) / 1000)) return null
    return payload.email
  } catch {
    return null
  }
}

// ── 구성원 ──────────────────────────────────────────────────────────────────────
export const masters = (env: Env) =>
  new Set((env.MASTER_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))

export const isInvited = async (db: D1Database, email: string) =>
  (await db.prepare('select 1 as x from invites where email = ?').bind(email).first<{ x: number }>()) !== null

/** 초대됐거나 마스터인지 — 트루베이스 구성원. */
export const isMember = async (env: Env, email: string) => masters(env).has(email) || (await isInvited(env.HUB_DB, email))

// ── 해시·무작위 ─────────────────────────────────────────────────────────────────
export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)))

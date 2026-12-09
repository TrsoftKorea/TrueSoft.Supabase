// 운영자 AI 연결의 OAuth 2.1 인증 서버(Claude 커스텀 커넥터용). 토큰·코드는 D1 에 해시로만 둔다.
//
// 흐름: Claude 가 /oauth/register 로 앱을 등록(DCR) → 운영자를 /oauth/authorize(콘솔 화면)로 보낸다 → 운영자가 콘솔 계정으로
// 로그인하고 동의 → /oauth/approve 가 1회용 코드를 준다 → Claude 가 /oauth/token 에서 접근·갱신 토큰으로 바꾼다 →
// /mcp 요청마다 접근 토큰을 싣는다.
//
// 연결이 끊기는 때: 운영자가 콘솔에서 끊음 · 비밀번호를 바꿈 · 초대가 지워짐(token_cutoffs) · 구성원이 아님.
// 끊긴 연결의 토큰은 /mcp 와 /oauth/token 이 모두 거절한다 — Claude 에서 다시 연결해야 한다.
import { cutoffOf, ensureSchema, isMember, randomToken, sha256Hex, type Env } from './core'

export const ACCESS_TTL_SECONDS = 3600
const REFRESH_TTL_SECONDS = 30 * 24 * 3600
const CODE_TTL_SECONDS = 600
export const SCOPES = ['console', 'offline_access']

export const resourceOf = (origin: string) => `${origin}/mcp`
export const protectedResourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/mcp`

export class OAuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message)
  }
}

// ── 돌아오는 주소 ────────────────────────────────────────────────────────────────
// Claude 의 돌아오는 주소와 내 컴퓨터(Claude Code 등)만 받는다 — 아무 앱이나 등록해 운영자를 속여 동의받지 못하게.
const CLAUDE_CALLBACKS = new Set(['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'])

function loopback(uri: string): URL | null {
  try {
    const u = new URL(uri)
    if (u.protocol !== 'http:' || (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1' && u.hostname !== '[::1]')) return null
    return u
  } catch {
    return null
  }
}

export const allowedRedirect = (uri: string) => CLAUDE_CALLBACKS.has(uri) || loopback(uri) !== null

/** 등록한 주소와 맞는지. 내 컴퓨터 주소는 포트를 보지 않는다(RFC 8252 — 앱이 그때그때 빈 포트를 연다). */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true
  const g = loopback(given)
  if (!g) return false
  return registered.some((r) => {
    const u = loopback(r)
    return !!u && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search
  })
}

// ── 앱 등록(DCR, RFC 7591) ───────────────────────────────────────────────────────
export type Client = { client_id: string; client_name: string; redirect_uris: string[] }

export async function registerClient(env: Env, body: Record<string, unknown>): Promise<Client & { client_id_issued_at: number }> {
  const db = env.HUB_DB
  await ensureSchema(db)
  const uris = Array.isArray(body['redirect_uris']) ? body['redirect_uris'].filter((u): u is string => typeof u === 'string') : []
  if (uris.length === 0 || uris.length > 10) throw new OAuthError('invalid_redirect_uri', 'redirect_uris 가 필요합니다.')
  const bad = uris.find((u) => !allowedRedirect(u))
  if (bad) throw new OAuthError('invalid_redirect_uri', `받지 않는 돌아오는 주소입니다: ${bad}`)
  const method = body['token_endpoint_auth_method']
  if (method !== undefined && method !== 'none') {
    throw new OAuthError('invalid_client_metadata', 'token_endpoint_auth_method 는 none 만 받습니다.')
  }
  const name = typeof body['client_name'] === 'string' ? body['client_name'].slice(0, 80) : ''
  const now = new Date()
  const client = { client_id: `tb_${randomToken(16)}`, client_name: name, redirect_uris: uris }
  // 동의까지 가지 않은 등록은 하루 뒤 지운다 — 아무나 등록만 끝없이 쌓지 못하게.
  await db.batch([
    db.prepare(`delete from oauth_clients where created_at < ?1
                  and client_id not in (select client_id from oauth_grants)`)
      .bind(new Date(now.getTime() - 86400_000).toISOString()),
    db.prepare('insert into oauth_clients (client_id, client_name, redirect_uris, created_at) values (?, ?, ?, ?)')
      .bind(client.client_id, name, JSON.stringify(uris), now.toISOString()),
  ])
  return { ...client, client_id_issued_at: Math.floor(now.getTime() / 1000) }
}

export async function findClient(env: Env, clientId: string): Promise<Client | null> {
  await ensureSchema(env.HUB_DB)
  const row = await env.HUB_DB
    .prepare('select client_id, client_name, redirect_uris from oauth_clients where client_id = ?')
    .bind(clientId)
    .first<{ client_id: string; client_name: string; redirect_uris: string }>()
  return row ? { client_id: row.client_id, client_name: row.client_name, redirect_uris: JSON.parse(row.redirect_uris) as string[] } : null
}

// ── 동의 → 코드 ──────────────────────────────────────────────────────────────────
export type AuthorizeRequest = {
  clientId: string
  redirectUri: string
  codeChallenge: string
  codeChallengeMethod: string
  resource: string
  scope: string
}

/** 동의 화면에 보여 주기 전·코드를 주기 전에 요청이 맞는지 본다. 돌아오는 주소가 틀리면 그 주소로 돌려보내지 않는다. */
export async function checkAuthorize(env: Env, origin: string, r: AuthorizeRequest): Promise<Client> {
  const client = r.clientId ? await findClient(env, r.clientId) : null
  if (!client) throw new OAuthError('invalid_client', '등록되지 않은 앱입니다. Claude 에서 연결을 다시 시작해 주세요.')
  if (!redirectMatches(client.redirect_uris, r.redirectUri)) throw new OAuthError('invalid_request', '돌아오는 주소가 등록한 것과 다릅니다.')
  if (r.codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(r.codeChallenge)) {
    throw new OAuthError('invalid_request', 'PKCE(S256)가 필요합니다.')
  }
  // resource 를 안 보내는 앱도 있어 없으면 이 서버의 주소로 본다. 보냈으면 정확히 맞아야 한다(RFC 8707).
  if (r.resource && r.resource !== resourceOf(origin)) throw new OAuthError('invalid_target', '이 서버의 주소가 아닙니다.')
  return client
}

export async function issueCode(env: Env, origin: string, email: string, r: AuthorizeRequest): Promise<string> {
  const code = randomToken(32)
  await env.HUB_DB
    .prepare(`insert into oauth_codes (code_hash, client_id, email, redirect_uri, code_challenge, resource, scope, expires_at)
              values (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(await sha256Hex(code), r.clientId, email, r.redirectUri, r.codeChallenge, r.resource || resourceOf(origin),
      r.scope, new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString())
    .run()
  return code
}

// ── 토큰 ─────────────────────────────────────────────────────────────────────────
export type TokenResponse = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

async function issueTokens(env: Env, grantId: string, scope: string): Promise<TokenResponse> {
  const access = randomToken(32)
  const refresh = randomToken(32)
  const now = Date.now()
  await env.HUB_DB.batch([
    // 만료된 지 하루 지난 토큰 줄은 그때그때 지운다.
    env.HUB_DB.prepare('delete from oauth_tokens where expires_at < ?').bind(new Date(now - 86400_000).toISOString()),
    env.HUB_DB.prepare('insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values (?, ?, ?, ?)')
      .bind(await sha256Hex(access), grantId, 'access', new Date(now + ACCESS_TTL_SECONDS * 1000).toISOString()),
    env.HUB_DB.prepare('insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values (?, ?, ?, ?)')
      .bind(await sha256Hex(refresh), grantId, 'refresh', new Date(now + REFRESH_TTL_SECONDS * 1000).toISOString()),
  ])
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope }
}

async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const b64 = btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return b64 === challenge
}

export async function exchangeCode(env: Env, origin: string, form: URLSearchParams): Promise<TokenResponse> {
  const db = env.HUB_DB
  await ensureSchema(db)
  const code = form.get('code') ?? ''
  const clientId = form.get('client_id') ?? ''
  // 한 번만 쓴다 — 쓴 표시를 먼저 남기고(동시 요청은 한쪽만 줄을 받는다) 나머지를 본다.
  const row = await db
    .prepare(`update oauth_codes set used_at = ?1 where code_hash = ?2 and used_at is null
              returning client_id, email, redirect_uri, code_challenge, resource, scope, expires_at`)
    .bind(new Date().toISOString(), await sha256Hex(code))
    .first<{ client_id: string; email: string; redirect_uri: string; code_challenge: string; resource: string; scope: string; expires_at: string }>()
  if (!row || row.expires_at < new Date().toISOString()) throw new OAuthError('invalid_grant', '코드가 없거나 만료됐습니다.')
  if (row.client_id !== clientId) throw new OAuthError('invalid_grant', '코드를 받은 앱이 아닙니다.')
  if (row.redirect_uri !== (form.get('redirect_uri') ?? '')) throw new OAuthError('invalid_grant', '돌아오는 주소가 다릅니다.')
  if (!(await pkceMatches(form.get('code_verifier') ?? '', row.code_challenge))) throw new OAuthError('invalid_grant', 'PKCE 확인에 실패했습니다.')
  const resource = form.get('resource')
  if (resource && resource !== row.resource) throw new OAuthError('invalid_target', '코드를 받을 때와 다른 주소입니다.')
  if (row.resource !== resourceOf(origin)) throw new OAuthError('invalid_target', '이 서버의 주소가 아닙니다.')
  if (!(await isMember(env, row.email))) throw new OAuthError('invalid_grant', '트루베이스에 초대되지 않은 계정입니다.')
  const client = await findClient(env, clientId)
  const grantId = randomToken(16)
  await db
    .prepare('insert into oauth_grants (id, email, client_id, client_name, created_at) values (?, ?, ?, ?, ?)')
    .bind(grantId, row.email, clientId, client?.client_name ?? '', new Date().toISOString())
    .run()
  return issueTokens(env, grantId, row.scope || SCOPES.join(' '))
}

export async function refreshTokens(env: Env, form: URLSearchParams): Promise<TokenResponse> {
  const db = env.HUB_DB
  await ensureSchema(db)
  const now = new Date().toISOString()
  // 갱신 토큰도 한 번만 쓴다(돌려 바꾸기) — 쓴 표시를 먼저 남긴다.
  const row = await db
    .prepare(`update oauth_tokens set used_at = ?1 where token_hash = ?2 and kind = 'refresh' and used_at is null and expires_at > ?1
              returning grant_id`)
    .bind(now, await sha256Hex(form.get('refresh_token') ?? ''))
    .first<{ grant_id: string }>()
  if (!row) throw new OAuthError('invalid_grant', '갱신 토큰이 없거나 만료됐습니다.')
  const grant = await liveGrant(env, row.grant_id)
  if (!grant) throw new OAuthError('invalid_grant', '연결이 끊겼습니다. Claude 에서 다시 연결해 주세요.')
  const clientId = form.get('client_id')
  if (clientId && clientId !== grant.client_id) throw new OAuthError('invalid_grant', '토큰을 받은 앱이 아닙니다.')
  return issueTokens(env, grant.id, SCOPES.join(' '))
}

type Grant = { id: string; email: string; client_id: string; client_name: string; created_at: string }

/** 아직 살아 있는 연결인지 — 끊지 않았고, 구성원이고, 연결한 뒤에 비밀번호를 바꾸거나 초대가 지워지지 않았다. */
async function liveGrant(env: Env, grantId: string): Promise<Grant | null> {
  const g = await env.HUB_DB
    .prepare('select id, email, client_id, client_name, created_at from oauth_grants where id = ? and revoked_at is null')
    .bind(grantId)
    .first<Grant>()
  if (!g) return null
  if (!(await isMember(env, g.email))) return null
  const cut = await cutoffOf(env.HUB_DB, g.email)
  if (cut && g.created_at < cut) return null
  return g
}

/** /mcp 의 접근 토큰 확인. 맞으면 운영자 이메일과 연결 id. */
export async function authenticate(env: Env, bearer: string): Promise<{ email: string; grantId: string } | null> {
  if (!bearer) return null
  const db = env.HUB_DB
  await ensureSchema(db)
  const now = new Date().toISOString()
  const row = await db
    .prepare("select grant_id from oauth_tokens where token_hash = ? and kind = 'access' and expires_at > ?")
    .bind(await sha256Hex(bearer), now)
    .first<{ grant_id: string }>()
  if (!row) return null
  const grant = await liveGrant(env, row.grant_id)
  if (!grant) return null
  // 마지막 사용 시각은 분 단위로만 갱신한다 — 요청마다 쓰지 않게.
  await db.prepare("update oauth_grants set last_used_at = ?1 where id = ?2 and (last_used_at is null or last_used_at < ?3)")
    .bind(now, grant.id, new Date(Date.now() - 60_000).toISOString())
    .run()
  return { email: grant.email, grantId: grant.id }
}

/** RFC 7009 — 접근·갱신 토큰을 받으면 그 연결 전체를 끊는다. 모르는 토큰도 성공으로 답한다. */
export async function revokeToken(env: Env, token: string): Promise<void> {
  const db = env.HUB_DB
  await ensureSchema(db)
  const row = await db.prepare('select grant_id from oauth_tokens where token_hash = ?').bind(await sha256Hex(token)).first<{ grant_id: string }>()
  if (row) await revokeGrant(env, row.grant_id)
}

export async function revokeGrant(env: Env, grantId: string): Promise<void> {
  const db = env.HUB_DB
  await db.batch([
    db.prepare('update oauth_grants set revoked_at = ? where id = ? and revoked_at is null').bind(new Date().toISOString(), grantId),
    db.prepare('delete from oauth_tokens where grant_id = ?').bind(grantId),
  ])
}

/** 운영자 한 명의 연결 목록(콘솔 「AI 연결」). 끊은 것은 뺀다. */
export async function listGrants(env: Env, email: string) {
  await ensureSchema(env.HUB_DB)
  const { results } = await env.HUB_DB
    .prepare(`select id, client_name, created_at, last_used_at from oauth_grants
              where email = ? and revoked_at is null order by created_at desc`)
    .bind(email)
    .all<{ id: string; client_name: string; created_at: string; last_used_at: string | null }>()
  const cut = await cutoffOf(env.HUB_DB, email)
  // 비밀번호를 바꿔 이미 끊긴 연결은 보이지 않는다(끊기 버튼을 눌러도 바뀌는 것이 없다).
  return results.filter((g) => !cut || g.created_at >= cut)
}

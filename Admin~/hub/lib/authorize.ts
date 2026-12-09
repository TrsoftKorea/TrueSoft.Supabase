// 콘솔의 동의 화면(/oauth/authorize, 콘솔 SPA)이 넘기는 요청을 읽는다. 키 이름은 OAuth 주소의 쿼리 이름 그대로다.
import { OAuthError, type AuthorizeRequest } from './oauth'

export type AuthorizeBody = Record<string, unknown>

const s = (b: AuthorizeBody, k: string) => (typeof b[k] === 'string' ? (b[k] as string) : '')

export function readAuthorize(b: AuthorizeBody): AuthorizeRequest & { state: string } {
  if (s(b, 'response_type') !== 'code') throw new OAuthError('unsupported_response_type', 'response_type 은 code 만 받습니다.')
  return {
    clientId: s(b, 'client_id'),
    redirectUri: s(b, 'redirect_uri'),
    codeChallenge: s(b, 'code_challenge'),
    codeChallengeMethod: s(b, 'code_challenge_method'),
    resource: s(b, 'resource'),
    scope: s(b, 'scope'),
    state: s(b, 'state'),
  }
}

/** 돌아오는 주소에 결과를 붙인다. state 는 받은 그대로 돌려준다. */
export function redirectWith(redirectUri: string, params: Record<string, string>, state: string, issuer: string): string {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  if (state) u.searchParams.set('state', state)
  // RFC 9207 — 어느 인증 서버가 준 결과인지.
  u.searchParams.set('iss', issuer)
  return u.toString()
}

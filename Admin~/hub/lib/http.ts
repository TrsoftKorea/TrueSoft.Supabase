// AI 연결 주소들의 응답 꼴. OAuth 응답은 캐시하지 않는다(RFC 6749 5.1).
import { OAuthError } from './oauth'

export const OPEN_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'www-authenticate, mcp-session-id',
}

export const preflight = () => new Response(null, { status: 204, headers: OPEN_CORS })

export const jsonNoStore = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...OPEN_CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache', ...extra },
  })

/** OAuthError 는 RFC 꼴({error, error_description})로, 그 밖은 server_error 로. */
export function oauthFail(e: unknown, where: string): Response {
  if (e instanceof OAuthError) return jsonNoStore({ error: e.code, error_description: e.message }, e.status)
  console.error(`[oauth] ${where} 실패: ${e}`)
  return jsonNoStore({ error: 'server_error', error_description: '처리에 실패했습니다.' }, 500)
}

export const originOf = (request: Request) => new URL(request.url).origin

// POST /oauth/register — 앱 등록(DCR, RFC 7591). Claude 가 처음 연결할 때 부른다.
import type { Ctx } from '../../lib/core'
import { jsonNoStore, oauthFail, preflight } from '../../lib/http'
import { OAuthError, registerClient } from '../../lib/oauth'

export const onRequestOptions = preflight
export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') throw new OAuthError('invalid_client_metadata', '요청 본문을 읽을 수 없습니다.')
    const c = await registerClient(env, body)
    return jsonNoStore({
      client_id: c.client_id,
      client_id_issued_at: c.client_id_issued_at,
      client_name: c.client_name,
      redirect_uris: c.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }, 201)
  } catch (e) {
    return oauthFail(e, 'register')
  }
}

// POST /oauth/revoke — 토큰 철회(RFC 7009). 받은 토큰이 속한 연결 전체를 끊는다. 모르는 토큰에도 200.
import type { Ctx } from '../../lib/core'
import { oauthFail, OPEN_CORS, preflight } from '../../lib/http'
import { revokeToken } from '../../lib/oauth'

export const onRequestOptions = preflight
export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  try {
    const form = new URLSearchParams(await request.text())
    const token = form.get('token') ?? ''
    if (token) await revokeToken(env, token)
    return new Response(null, { status: 200, headers: OPEN_CORS })
  } catch (e) {
    return oauthFail(e, 'revoke')
  }
}

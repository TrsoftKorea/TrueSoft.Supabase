// POST /oauth/token — 코드·갱신 토큰을 접근 토큰으로 바꾼다. 본문은 form-urlencoded(RFC 6749).
import type { Ctx } from '../../lib/core'
import { jsonNoStore, oauthFail, originOf, preflight } from '../../lib/http'
import { exchangeCode, OAuthError, refreshTokens } from '../../lib/oauth'

export const onRequestOptions = preflight
export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  try {
    const type = request.headers.get('Content-Type') ?? ''
    if (!type.includes('application/x-www-form-urlencoded')) {
      throw new OAuthError('invalid_request', '본문은 application/x-www-form-urlencoded 여야 합니다.')
    }
    const form = new URLSearchParams(await request.text())
    switch (form.get('grant_type')) {
      case 'authorization_code':
        return jsonNoStore(await exchangeCode(env, originOf(request), form))
      case 'refresh_token':
        return jsonNoStore(await refreshTokens(env, form))
      default:
        throw new OAuthError('unsupported_grant_type', 'authorization_code·refresh_token 만 받습니다.')
    }
  } catch (e) {
    return oauthFail(e, 'token')
  }
}

// POST /oauth/approve — 동의 화면에서 「허용」·「거부」를 누르면 부른다. 콘솔 로그인으로 받은 초대 표(hubToken)로
// 누구인지 확인하고, 앱으로 돌아갈 주소(코드 또는 거부)를 준다. 화면이 그 주소로 이동한다.
import { HubError, isMember, verifyToken, type Ctx } from '../../lib/core'
import { readAuthorize, redirectWith } from '../../lib/authorize'
import { jsonNoStore, oauthFail, originOf, preflight } from '../../lib/http'
import { checkAuthorize, issueCode, OAuthError } from '../../lib/oauth'

export const onRequestOptions = preflight
export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  try {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const origin = originOf(request)
    const req = readAuthorize(body)
    await checkAuthorize(env, origin, req)
    if (body['deny'] === true) {
      return jsonNoStore({ redirect: redirectWith(req.redirectUri, { error: 'access_denied' }, req.state, origin) })
    }
    const hubToken = typeof body['hubToken'] === 'string' ? body['hubToken'] : ''
    const email = hubToken ? await verifyToken(env.HUB_DB, hubToken) : null
    if (!email) throw new OAuthError('login_required', '로그인이 필요합니다.', 401)
    if (!(await isMember(env, email))) throw new OAuthError('access_denied', '트루베이스에 초대되지 않은 계정입니다.', 403)
    const code = await issueCode(env, origin, email, req)
    return jsonNoStore({ redirect: redirectWith(req.redirectUri, { code }, req.state, origin) })
  } catch (e) {
    if (e instanceof HubError) return jsonNoStore({ error: 'server_error', error_description: e.message }, e.status)
    return oauthFail(e, 'approve')
  }
}

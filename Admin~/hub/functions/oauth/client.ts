// POST /oauth/client — 동의 화면이 로그인 전에 부른다. 연결을 요청한 앱이 맞는지 보고 이름을 준다.
// 돌아오는 주소가 틀리면 그 주소로 돌려보내지 않고 화면에 오류만 보인다(RFC 6749 4.1.2.1).
import type { Ctx } from '../../lib/core'
import { readAuthorize } from '../../lib/authorize'
import { jsonNoStore, oauthFail, originOf, preflight } from '../../lib/http'
import { checkAuthorize } from '../../lib/oauth'

export const onRequestOptions = preflight
export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  try {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const client = await checkAuthorize(env, originOf(request), readAuthorize(body))
    return jsonNoStore({ clientName: client.client_name })
  } catch (e) {
    return oauthFail(e, 'client')
  }
}

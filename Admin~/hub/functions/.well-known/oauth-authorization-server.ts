// GET /.well-known/oauth-authorization-server — 인증 서버 메타데이터(RFC 8414).
import { jsonNoStore, originOf, preflight } from '../../lib/http'
import { authorizationServer } from '../../lib/metadata'

export const onRequestOptions = preflight
export const onRequestGet = ({ request }: { request: Request }) => jsonNoStore(authorizationServer(originOf(request)))

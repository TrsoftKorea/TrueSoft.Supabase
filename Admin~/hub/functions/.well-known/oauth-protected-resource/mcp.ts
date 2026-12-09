// GET /.well-known/oauth-protected-resource/mcp — /mcp 의 보호 리소스 메타데이터(RFC 9728).
import { jsonNoStore, originOf, preflight } from '../../../lib/http'
import { protectedResource } from '../../../lib/metadata'

export const onRequestOptions = preflight
export const onRequestGet = ({ request }: { request: Request }) => jsonNoStore(protectedResource(originOf(request)))

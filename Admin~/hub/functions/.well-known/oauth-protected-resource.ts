// GET /.well-known/oauth-protected-resource — 경로 없이 묻는 앱도 있어 /mcp 의 것과 같은 내용을 둔다.
import { jsonNoStore, originOf, preflight } from '../../lib/http'
import { protectedResource } from '../../lib/metadata'

export const onRequestOptions = preflight
export const onRequestGet = ({ request }: { request: Request }) => jsonNoStore(protectedResource(originOf(request)))

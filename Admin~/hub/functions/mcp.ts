// POST /mcp — 운영자 AI 연결의 MCP 서버(Streamable HTTP, 요청마다 새로 처리 — 세션을 두지 않는다).
// 운영자가 Claude 의 커스텀 커넥터에 이 주소를 넣고 콘솔 계정으로 로그인하면, Claude 가 그 운영자 권한으로 콘솔 기능을 쓴다.
// 인증은 lib/oauth.ts, 도구는 lib/tools.ts, 부를 수 있는 콘솔 기능은 admin-api/ai-actions.ts 가 정한다.
import { HubError, type Ctx } from '../lib/core'
import { OPEN_CORS, originOf, preflight } from '../lib/http'
import { authenticate, protectedResourceMetadataUrl } from '../lib/oauth'
import { errorText, findTool, TOOLS, toolText } from '../lib/tools'
import { approvalSummary } from '../../supabase/functions/admin-api/ai-actions'

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']

const INSTRUCTIONS = `트루베이스 운영 콘솔에 연결합니다. 이 운영자의 권한으로 프로젝트(게임)마다 콘솔 기능을 씁니다.
1. list_projects 로 프로젝트 키를 받는다.
2. describe_actions 로 부를 수 있는 기능과 인자를 본다.
3. 조회는 console_read, 설정 변경은 console_change, 플레이어 데이터 수정은 update_player_data.
console_change 의 설정 변경은 실제 게임에 바로 반영되니 운영자에게 확인받고 부른다.
플레이어에게 닿는 일(${approvalSummary()})은 바로 실행되지 않고 승인 대기로 올라간다 — 응답의 pendingId 를 운영자에게 알리고, 결과는 aiPending.get 으로 본다.
게시·쿠폰 수정·차단·초기화·되돌리기·점검·권한·서비스 연결 키는 할 수 없다.`

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

const rpcResult = (id: RpcRequest['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result })
const rpcError = (id: RpcRequest['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...OPEN_CORS, 'Content-Type': 'application/json' } })

/** 401 — Claude 는 WWW-Authenticate 의 resource_metadata 를 따라가 로그인을 시작한다. */
function unauthorized(origin: string, description: string) {
  return new Response(JSON.stringify({ error: 'invalid_token', error_description: description }), {
    status: 401,
    headers: {
      ...OPEN_CORS,
      'Content-Type': 'application/json',
      'WWW-Authenticate': `Bearer resource_metadata="${protectedResourceMetadataUrl(origin)}", error="invalid_token", error_description="${description}"`,
    },
  })
}

export const onRequestOptions = preflight

// 서버가 먼저 보내는 흐름(SSE)은 쓰지 않는다.
export const onRequestGet = () => new Response(null, { status: 405, headers: { ...OPEN_CORS, Allow: 'POST' } })
export const onRequestDelete = () => new Response(null, { status: 405, headers: { ...OPEN_CORS, Allow: 'POST' } })

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  const origin = originOf(request)
  const auth = request.headers.get('Authorization') ?? ''
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  let who: { email: string; grantId: string } | null
  try {
    who = await authenticate(env, bearer)
  } catch (e) {
    console.error(`[mcp] 인증 확인 실패: ${e}`)
    return reply({ error: 'server_error' }, e instanceof HubError ? e.status : 503)
  }
  if (!who) return unauthorized(origin, bearer ? 'token expired or revoked' : 'login required')

  let msg: RpcRequest
  try {
    msg = (await request.json()) as RpcRequest
  } catch {
    return reply(rpcError(null, -32700, 'JSON 을 읽을 수 없습니다.'), 400)
  }
  if (Array.isArray(msg)) return reply(rpcError(null, -32600, '여러 요청을 묶어 보내는 것은 받지 않습니다.'), 400)
  // id 가 없으면 알림(notification)이다 — 답할 것이 없다.
  if (msg.id === undefined || msg.id === null) return new Response(null, { status: 202, headers: OPEN_CORS })

  const ctx = { env, origin, email: who.email }
  switch (msg.method) {
    case 'initialize': {
      const asked = typeof msg.params?.['protocolVersion'] === 'string' ? (msg.params['protocolVersion'] as string) : ''
      return reply(rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'truebase-console', title: '트루베이스 운영 콘솔', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      }))
    }
    case 'ping':
      return reply(rpcResult(msg.id, {}))
    case 'tools/list':
      return reply(rpcResult(msg.id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
      }))
    case 'tools/call': {
      const name = typeof msg.params?.['name'] === 'string' ? (msg.params['name'] as string) : ''
      const tool = findTool(name)
      if (!tool) return reply(rpcError(msg.id, -32602, `모르는 도구입니다: ${name}`))
      const args = (msg.params?.['arguments'] ?? {}) as Record<string, unknown>
      try {
        const result = await tool.run(ctx, typeof args === 'object' && args ? args : {})
        return reply(rpcResult(msg.id, { content: [{ type: 'text', text: toolText(result) }], isError: false }))
      } catch (e) {
        if (!(e instanceof Error) || e.constructor === Error) console.error(`[mcp] ${name} 실패: ${e}`)
        return reply(rpcResult(msg.id, { content: [{ type: 'text', text: errorText(e) }], isError: true }))
      }
    }
    default:
      return reply(rpcError(msg.id, -32601, `지원하지 않는 요청입니다: ${msg.method ?? ''}`))
  }
}

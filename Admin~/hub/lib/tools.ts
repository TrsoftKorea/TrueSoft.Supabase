// AI 연결의 도구 목록 — 표 하나다. 새 도구(예: 서버 함수 초안 쓰기·시험 실행)는 TOOLS 에 줄을 더하면 된다.
// 읽기와 쓰기를 한 도구에 섞지 않는다(Claude 커넥터 심사 기준). 무엇을 부를 수 있는지는 ai-actions.ts 하나가 정한다.
import { AI_ACTION_NOTES } from '../../supabase/functions/admin-api/ai-action-notes'
import { AI_ACTION_PARAMS } from '../../supabase/functions/admin-api/ai-action-params'
import { AI_APPROVAL, AI_CHANGE, AI_PLAYER_ACTION, AI_READ, aiKindOf, approvalSummary, type AiKind } from '../../supabase/functions/admin-api/ai-actions'
import type { Env } from './core'
import { AdminError, callProject, findProject, listProjects } from './projects'

export type ToolContext = { env: Env; origin: string; email: string }

type JsonSchema = Record<string, unknown>
export type Tool = {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean; title: string }
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>
}

/** 도구가 AI 에게 돌려줄 실패. 메시지는 AI 가 읽고 고쳐 부를 수 있게 쓴다. */
export class ToolError extends Error {}

const projectArg = { type: 'string', description: 'list_projects 가 준 프로젝트 키(key).' }
const actionArg = (kind: string) => ({ type: 'string', description: `describe_actions 의 ${kind} 목록에 있는 action 이름. 예: "players.list".` })
const paramsArg = {
  type: 'object',
  description: 'action 의 인자. describe_actions 가 준 params 의 이름 그대로 넣는다. 인자가 없으면 빈 객체.',
  additionalProperties: true,
}

const str = (args: Record<string, unknown>, k: string) => {
  const v = args[k]
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`${k} 가 필요합니다.`)
  return v.trim()
}
const obj = (args: Record<string, unknown>, k: string) => {
  const v = args[k] ?? {}
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ToolError(`${k} 는 객체여야 합니다.`)
  return v as Record<string, unknown>
}

async function callChecked(ctx: ToolContext, args: Record<string, unknown>, want: AiKind) {
  const action = str(args, 'action')
  // 승인 대기 action 도 console_change 로 부른다 — admin-api 가 실행 대신 승인 대기로 쌓는다.
  const kind = aiKindOf(action) === 'approval' ? 'change' : aiKindOf(action)
  if (kind !== want) {
    if (kind === 'read') throw new ToolError(`${action} 은 조회입니다. console_read 로 부르세요.`)
    if (kind === 'change') throw new ToolError(`${action} 은 변경입니다. console_change 로 부르세요.`)
    if (kind === 'player') throw new ToolError(`${action} 은 update_player_data 로만 부릅니다.`)
    throw new ToolError(`${action} 은 AI 연결로 할 수 없는 일입니다. describe_actions 로 할 수 있는 일을 확인하거나, 운영 콘솔에서 직접 해 주세요.`)
  }
  const p = findProject(str(args, 'project'))
  return callProject(ctx.env, ctx.email, p, action, obj(args, 'params'))
}

/** 생성된 꼴 옆에 손으로 쓴 설명을 붙인다 — "any — 아이템 배열 …". */
function paramsOf(action: string) {
  const base = AI_ACTION_PARAMS[action] ?? { params: {} }
  const notes = AI_ACTION_NOTES[action] ?? {}
  const params = Object.fromEntries(Object.entries(base.params).map(([k, t]) => [k, notes[k] ? `${t} — ${notes[k]}` : t]))
  return { ...base, params }
}

function describe(kind: string) {
  const one = (action: string, k: AiKind, description: string) => ({
    action, kind: k, description, ...paramsOf(action),
  })
  const reads = Object.entries(AI_READ).map(([a, d]) => one(a, 'read', d))
  const changes = Object.entries(AI_CHANGE).map(([a, d]) => one(a, 'change', d))
  const approvals = Object.entries(AI_APPROVAL).map(([a, d]) => one(a, 'approval', d))
  return {
    approval_note: `플레이어에게 바로 닿는 일(${approvalSummary()})은 부르면 바로 실행되지 않고 「승인 대기」로 올라갑니다. 응답의 pendingId 를 운영자에게 알리고, 운영자가 콘솔 「AI 승인 대기」에서 승인해야 실행됩니다. 처리 결과는 console_read 의 aiPending.get(id)로 확인합니다.`,
    params_legend: '"string" 필수 글자 · "string?" 선택 글자 · "boolean?" true 면 켜짐 · "integer a~b" 정수 범위 · "any" 꼴은 action 이 따로 본다 — " — " 뒤에 허용 값·형식·예시가 있다(없으면 먼저 조회해 같은 꼴로). via 가 있으면 그 함수가 더 받는 인자가 있다.',
    read: kind === 'change' ? undefined : reads,
    change: kind === 'read' ? undefined : changes,
    approval: kind === 'read' ? undefined : approvals,
    player_data: kind === 'read' ? undefined : { tool: 'update_player_data', action: AI_PLAYER_ACTION, ...paramsOf(AI_PLAYER_ACTION) },
    not_allowed: '게시(schema.publish 등)·쿠폰 수정·삭제·차단·초기화·되돌리기·점검·권한·서비스 연결 키·결제 상품 등은 AI 연결로 할 수 없습니다. 운영자가 콘솔에서 합니다. approval 목록의 일은 할 수 있지만 운영자 승인 뒤에 실행됩니다.',
  }
}

export const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    title: '프로젝트 목록',
    description: '이 운영자가 들어갈 수 있는 트루베이스 프로젝트(게임)의 키와 이름. 다른 도구의 project 인자에 key 를 넣는다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: '프로젝트 목록', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (ctx) => listProjects(ctx.env, ctx.email),
  },
  {
    name: 'describe_actions',
    title: '할 수 있는 일',
    description: 'AI 연결로 부를 수 있는 콘솔 기능(action)과 인자. 처음에 한 번 불러 어떤 action 이 있는지 본다. kind 로 조회(read)·변경(change)만 고를 수 있다.',
    inputSchema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['all', 'read', 'change'], description: '보고 싶은 종류. 기본 all.' } },
      additionalProperties: false,
    },
    annotations: { title: '할 수 있는 일', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (_ctx, args) => describe(typeof args['kind'] === 'string' ? args['kind'] : 'all'),
  },
  {
    name: 'console_read',
    title: '콘솔 조회',
    description: '프로젝트의 콘솔 조회 기능 하나를 부른다(통계·플레이어·설정·기록 등). 아무것도 바꾸지 않는다. action 과 인자는 describe_actions 의 read 목록을 따른다.',
    inputSchema: {
      type: 'object',
      properties: { project: projectArg, action: actionArg('read'), params: paramsArg },
      required: ['project', 'action'],
      additionalProperties: false,
    },
    annotations: { title: '콘솔 조회', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (ctx, args) => callChecked(ctx, args, 'read'),
  },
  {
    name: 'console_change',
    title: '콘솔 설정 바꾸기',
    description: `프로젝트의 콘솔 변경 기능 하나를 부른다(우편·친구 설정, 원격 설정 게시 대기, 데이터 구조 변경 대기, 아이템 카탈로그, 신고 상태 등). 바로 반영되는 것이 있으니 바꾸기 전에 운영자에게 무엇을 어떻게 바꿀지 확인받는다. ${approvalSummary()}은 바로 실행되지 않고 승인 대기로 올라간다 — 응답의 pendingId 를 운영자에게 알린다. 게시는 하지 않는다 — 운영자가 콘솔에서 한다. 운영 기록에 AI 로 남는다.`,
    inputSchema: {
      type: 'object',
      properties: { project: projectArg, action: actionArg('change'), params: paramsArg },
      required: ['project', 'action'],
      additionalProperties: false,
    },
    annotations: { title: '콘솔 설정 바꾸기', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: (ctx, args) => callChecked(ctx, args, 'change'),
  },
  {
    name: 'update_player_data',
    title: '플레이어 데이터 수정',
    description: '플레이어 한 명의 저장 데이터 칸을 바꾸는 요청을 승인 대기로 올린다 — 운영자가 콘솔에서 승인해야 실제로 바뀐다. 결과로 승인 대기 번호(pendingId)와 바꿀 칸의 지금 값·새 값을 돌려준다. 칸 이름과 타입은 console_read 의 userData.columns 로, 지금 값은 userData.get 으로 본다. 처리 결과는 aiPending.get 으로 본다. 데이터 초기화·되돌리기는 할 수 없다.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectArg,
        accountId: { type: 'string', description: '플레이어 계정 ID(uuid). players.list 나 dataManagement.searchPlayers 로 찾는다.' },
        patch: {
          type: 'object',
          description: '바꿀 칸과 새 값. 예: {"gold": 1000}. 칸 이름은 userData.columns 의 이름 그대로, 값은 그 칸의 타입에 맞게.',
          additionalProperties: true,
        },
      },
      required: ['project', 'accountId', 'patch'],
      additionalProperties: false,
    },
    annotations: { title: '플레이어 데이터 수정', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: async (ctx, args) => {
      const accountId = str(args, 'accountId')
      const patch = obj(args, 'patch')
      const fields = Object.keys(patch)
      if (fields.length === 0) throw new ToolError('patch 에 바꿀 칸이 없습니다.')
      const p = findProject(str(args, 'project'))
      type Row = Record<string, unknown> | null
      const before = await callProject<Row>(ctx.env, ctx.email, p, 'userData.get', { accountId })
      if (!before) throw new ToolError('이 플레이어의 저장 데이터가 없습니다.')
      const missing = fields.filter((f) => !Object.hasOwn(before, f))
      if (missing.length) throw new ToolError(`없는 칸입니다: ${missing.join(', ')}. userData.columns 로 칸 이름을 확인해 주세요.`)
      const queued = await callProject<{ pendingId?: number; message?: string }>(ctx.env, ctx.email, p, AI_PLAYER_ACTION, { accountId, patch })
      return {
        project: p.key,
        accountId,
        pendingId: queued?.pendingId ?? null,
        status: '승인 대기 — 운영자가 콘솔 「AI 승인 대기」에서 승인하면 바뀝니다',
        changes: fields.map((f) => ({ field: f, now: before[f] ?? null, requested: patch[f] ?? null })),
      }
    },
  },
]

export const findTool = (name: string) => TOOLS.find((t) => t.name === name)

/** 도구 결과 → MCP 응답 본문. Claude 는 결과를 15만 자 안팎에서 자르므로 넘으면 줄여서 알린다. */
const MAX_TEXT = 140_000
export function toolText(value: unknown): string {
  const text = JSON.stringify(value ?? null, null, 1)
  if (text.length <= MAX_TEXT) return text
  return `${text.slice(0, MAX_TEXT)}\n…(결과가 길어 ${text.length.toLocaleString()}자 중 앞부분만 보냅니다. page·pageSize·기간 인자로 좁혀 다시 부르세요.)`
}

export function errorText(e: unknown): string {
  if (e instanceof ToolError || e instanceof AdminError) return e.message
  if (e instanceof Error) return e.message
  return '처리에 실패했습니다.'
}

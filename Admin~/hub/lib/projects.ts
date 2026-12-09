// AI 연결 서버가 각 프로젝트의 운영 백엔드(admin-api)를 부른다. 그 운영자의 권한 그대로다.
//
// 프로젝트 목록은 콘솔과 같은 Admin~/projects.json(src/lib/projectList.ts 가 읽는다)이다. 대기 프로젝트(active false)와
// 그 운영자가 들어갈 수 없는 프로젝트는 빠진다.
// 로그인: 운영자 이메일로 초대 표를 바로 만들어 auth.hubLogin(client 'ai')에 보낸다 — 받은 로그인은 AI 허용 목록만 통하고
// 운영 기록에 AI 로 남는다(admin-api 가 막고 적는다). 받은 로그인은 잠깐 기억해 다시 쓴다.
import { PROJECT_LIST } from '../../src/lib/projectList'
import { issueToken, type Env } from './core'

export type ProjectEntry = { key: string; url: string }
export type Project = ProjectEntry & { name: string }

const CALL_TIMEOUT_MS = 60_000

const ENTRIES: ProjectEntry[] = PROJECT_LIST.map(({ key, url }) => ({ key, url }))

export class AdminError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function post<T>(url: string, action: string, params: Record<string, unknown>, token: string | null): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${url}/functions/v1/admin-api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ action, params }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
  } catch {
    throw new AdminError('프로젝트 서버에 연결하지 못했습니다.', 0)
  }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: string } | null
  if (!res.ok || !body?.ok) throw new AdminError(body?.error ?? `요청이 실패했습니다(HTTP ${res.status}).`, res.status)
  return body.data as T
}

// 프로젝트 로그인(7일) 기억 — 같은 함수 인스턴스 안에서만. 6시간마다 새로 받는다(운영자에서 빠진 것을 늦게 알아채지 않게).
const SESSION_REUSE_MS = 6 * 3600_000
const sessions = new Map<string, { token: string; at: number }>()

async function projectToken(env: Env, email: string, p: ProjectEntry, fresh = false): Promise<string> {
  const k = `${email}|${p.url}`
  const hit = sessions.get(k)
  if (!fresh && hit && Date.now() - hit.at < SESSION_REUSE_MS) return hit.token
  const hubToken = await issueToken(env.HUB_DB, email)
  const { token } = await post<{ token: string }>(p.url, 'auth.hubLogin', { hubToken, client: 'ai' }, null)
  if (sessions.size > 500) sessions.clear()
  sessions.set(k, { token, at: Date.now() })
  return token
}

/** 그 운영자가 들어갈 수 있는 프로젝트(대기 중 제외)와 이름. 이름은 콘솔 「프로젝트 정보」의 이름이다. */
export async function listProjects(env: Env, email: string): Promise<{ projects: Project[]; skipped: string[] }> {
  const skipped: string[] = []
  const rows = await Promise.all(ENTRIES.map(async (p) => {
    try {
      const look = await post<{ display_name: string | null; active: boolean }>(p.url, 'auth.consoleLook', {}, null)
      if (!look.active) return null
      await projectToken(env, email, p)
      return { ...p, name: look.display_name || p.key }
    } catch (e) {
      // 운영자가 아닌 프로젝트(403)는 조용히 뺀다. 그 밖의 실패는 이유를 알린다.
      if (!(e instanceof AdminError && e.status === 403)) skipped.push(`${p.key}: ${e instanceof Error ? e.message : e}`)
      return null
    }
  }))
  return { projects: rows.filter((r): r is Project => r !== null), skipped }
}

export function findProject(key: string): ProjectEntry {
  const p = ENTRIES.find((x) => x.key === key)
  if (!p) throw new AdminError(`모르는 프로젝트입니다: ${key}. list_projects 로 키를 확인해 주세요.`, 404)
  return p
}

/** 프로젝트의 콘솔 기능 하나를 그 운영자 권한(AI 로그인)으로 부른다. 로그인이 만료됐으면 한 번 새로 받는다. */
export async function callProject<T>(env: Env, email: string, p: ProjectEntry, action: string, params: Record<string, unknown>): Promise<T> {
  try {
    return await post<T>(p.url, action, params, await projectToken(env, email, p))
  } catch (e) {
    if (e instanceof AdminError && e.status === 401) return post<T>(p.url, action, params, await projectToken(env, email, p, true))
    throw e
  }
}

// 운영자 AI 연결 — 콘솔 쪽. 서버는 hub/functions(OAuth·MCP), 부를 수 있는 기능은 admin-api/ai-actions.ts 가 정한다.

/** Claude 의 커스텀 커넥터에 넣을 주소. 콘솔과 같은 주소의 /mcp 다. */
export const mcpUrl = () => `${window.location.origin}/mcp`

/** 동의 화면이 부르는 OAuth 주소(같은 주소의 /oauth/*). 실패는 서버가 준 설명 그대로 던진다. */
export async function postOAuth<T>(path: 'client' | 'approve', body: Record<string, unknown>): Promise<T> {
  if (__MOCK__) {
    // 가짜 데이터 화면에서는 앱 이름만 보이고, 허용·거부하면 콘솔 첫 화면으로 돌아간다.
    return (path === 'client' ? { clientName: 'Claude' } : { redirect: '/' }) as T
  }
  let res: Response
  try {
    res = await fetch(`/oauth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.')
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; error_description?: string }) | null
  if (!res.ok || !data || data.error) throw new Error(data?.error_description ?? `요청이 실패했습니다 (HTTP ${res.status}).`)
  return data
}

export type AiConnection = { id: string; client_name: string; created_at: string; last_used_at: string | null }

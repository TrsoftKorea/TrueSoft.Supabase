import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { callAdmin } from './api'
import type { ProjectTarget } from './projectTarget'
import { PlayerLink } from '../components/ui/PlayerLink'
import { Tag } from '../components/ui/StatusText'

export type AccountName = { name: string | null; exists: boolean }
/** null = 아직 못 받음·받기 실패 — 그때는 계정 번호를 그대로 보인다. */
type Names = Map<string, AccountName> | null

const Ctx = createContext<Names>(null)

/** 받는 플레이어 목록(accountIds)이 든 값들에서 계정 번호를 모은다. */
export function collectAccountIds(values: unknown[]): string[] {
  const out = new Set<string>()
  const walk = (v: unknown, key = '') => {
    if (Array.isArray(v)) { for (const x of v) (key === 'accountIds' && typeof x === 'string' ? out.add(x) : walk(x, key)); return }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k)
  }
  for (const v of values) walk(v)
  return [...out].sort()
}

/** 계정 번호 여럿의 닉네임을 한 번에 받는다. 목록이 같으면 다시 묻지 않는다. */
export function useAccountNames(target: ProjectTarget, ids: string[]): Names {
  const key = ids.join(',')
  const [names, setNames] = useState<Names>(null)
  useEffect(() => {
    if (!key) { setNames(new Map()); return }
    let alive = true
    callAdmin<{ account_id: string; display_name: string | null; exists: boolean }[]>(target, 'players.getNames', { accountIds: key.split(',') })
      .then((rows) => { if (alive) setNames(new Map(rows.map((r) => [r.account_id, { name: r.display_name, exists: r.exists }]))) })
      .catch(() => { if (alive) setNames(null) })
    return () => { alive = false }
  }, [target, key])
  return names
}

export function AccountNamesProvider({ names, children }: { names: Names; children: ReactNode }) {
  return <Ctx.Provider value={names}>{children}</Ctx.Provider>
}

/** 받는 플레이어 목록 — 「N명」 뒤에 닉네임(없으면 「이름 없음」)과 계정 번호 앞 8자. 지워진 계정은 회색 「없는 계정」. */
export function AccountNameList({ ids }: { ids: string[] }) {
  const names = useContext(Ctx)
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span>{`${ids.length}명`}</span>
      {ids.map((id) => {
        const n = names?.get(id)
        if (!names || !n) return <Tag key={id}>{id}</Tag>
        const short = <span className="font-mono text-xs text-neutral-500">{id.slice(0, 8)}</span>
        if (!n.exists) return <span key={id} className="inline-flex items-baseline gap-1 text-neutral-400" title={id}>없는 계정 {short}</span>
        return (
          <span key={id} className="inline-flex items-baseline gap-1">
            <PlayerLink accountId={id}>{n.name || '이름 없음'}</PlayerLink>
            {short}
          </span>
        )
      })}
    </span>
  )
}

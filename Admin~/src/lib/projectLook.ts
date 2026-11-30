import { useSyncExternalStore } from 'react'
import { callAdminPublic } from './api'
import { getProject, PROJECTS, type ProjectTarget } from './projectTarget'
import { UNNAMED_PROJECT } from './unnamedProject'
import { darkVariant } from './color'
import { isDarkMode, subscribeTheme } from './theme'

// 게임마다 운영 콘솔에서 쓰는 색·이름·아이콘. 각 게임 DB(ts_admin_console_settings)에 저장되고, 색을 정하지 않았으면
// projectTarget 의 기본색을 쓴다. 다음에 열 때 기본값이 잠깐 비치지 않도록 마지막 값을 브라우저에 기억해 둔다.
const STORAGE_KEY = 'tb_project_look'

// active: false 면 대기 중인 프로젝트(아직 꺼내지 않음). 한 번도 못 받았으면 값이 없고, 그때는 보인다 —
// 서버가 잠깐 응답하지 않았다고 운영 중인 게임이 목록에서 사라지면 안 된다.
export type ProjectLook = { color: string | null; name: string | null; icon: string | null; active?: boolean }
type Looks = Partial<Record<ProjectTarget, ProjectLook>>

function load(): Looks {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Looks) : {}
  } catch {
    return {}
  }
}

let looks: Looks = load()
const listeners = new Set<() => void>()

function update(next: Looks) {
  looks = next
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(looks))
  } catch {
    // 저장이 막힌 브라우저면 이번 실행 동안만 기억한다.
  }
  listeners.forEach((l) => l())
}

/** 이 게임에 고른 원래 색(설정 화면 값). 아직 못 받았거나 정하지 않았으면 기본색. */
export function projectBaseColor(target: ProjectTarget): string {
  return looks[target]?.color ?? getProject(target).color
}

/** 화면에 칠할 색 — 어두운 화면이면 채도·밝기를 낮춘 색. */
export const displayColor = (hex: string): string => (isDarkMode() ? darkVariant(hex) : hex)

/** 이 게임의 콘솔 색(화면에 칠할 색). */
export function projectColor(target: ProjectTarget): string {
  return displayColor(projectBaseColor(target))
}

/** 콘솔에 보이는 프로젝트 이름. 기본 이름은 없다 — 아직 정하지 않았으면 그 사실이 보이게 한다. */
export function projectName(target: ProjectTarget): string {
  return looks[target]?.name ?? UNNAMED_PROJECT
}

/** 게임 아이콘 그림(data URL). 없으면 null — 화면은 이름 첫 글자로 대신한다. */
export function projectIcon(target: ProjectTarget): string | null {
  return looks[target]?.icon ?? null
}

/** 대기 중이라 목록에 안 보이는 프로젝트인지. */
export function projectHidden(target: ProjectTarget): boolean {
  return looks[target]?.active === false
}

/** 설정을 저장한 직후 화면에 바로 반영한다. 대기·활성 여부는 넘기지 않으면 그대로 둔다. */
export function setProjectLook(target: ProjectTarget, look: ProjectLook) {
  const active = look.active ?? looks[target]?.active
  update({ ...looks, [target]: active === undefined ? look : { ...look, active } })
}

type ServerLook = { color: string | null; display_name?: string | null; icon?: string | null; active?: boolean }

export const toProjectLook = (s: ServerLook): ProjectLook => ({
  color: s.color ?? null,
  name: s.display_name ?? null,
  icon: s.icon ?? null,
  // 옛 서버는 이 값을 안 준다 — 그 서버의 프로젝트는 운영 중인 것이다.
  active: s.active ?? true,
})

/** 모든 게임의 표시 설정을 서버에서 다시 받는다. 한 게임이 응답하지 않아도 나머지는 반영한다. */
export async function refreshProjectLooks(): Promise<void> {
  const results = await Promise.all(
    PROJECTS.map(async (p) => {
      try {
        return [p.key, toProjectLook(await callAdminPublic<ServerLook>(p.key, 'auth.consoleLook'))] as const
      } catch {
        return [p.key, undefined] as const
      }
    }),
  )
  const next = { ...looks }
  for (const [key, look] of results) {
    if (look) next[key] = look // 못 받은 게임은 기억해 둔 값을 그대로 둔다
  }
  update(next)
}

/** 표시 설정이나 화면 모드가 바뀌면 다시 그리게 한다. */
export function useProjectLook(): {
  color: typeof projectColor; baseColor: typeof projectBaseColor; display: typeof displayColor
  name: typeof projectName; icon: typeof projectIcon; hidden: typeof projectHidden
} {
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => looks,
  )
  useSyncExternalStore(subscribeTheme, isDarkMode)
  return {
    color: projectColor, baseColor: projectBaseColor, display: displayColor, name: projectName, icon: projectIcon,
    hidden: projectHidden,
  }
}

/** 색만 쓰는 곳을 위한 줄임. */
export function useProjectColor(): (target: ProjectTarget) => string {
  return useProjectLook().color
}

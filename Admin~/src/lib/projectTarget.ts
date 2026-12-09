// 프로젝트 ↔ 백엔드 주소 매핑. 목록 자체는 projectList.ts 가 Admin~/projects.json 에서 읽는다(AI 연결 서버와 같은 원본).
// 대기 중인 프로젝트는 목록에 있어도 화면에 안 보인다 — 각 프로젝트 DB 가 정하고(projectLook 의 active),
// 마스터가 "새 프로젝트 만들기"에서 꺼낸다.
//
// publishable 키는 필요 없다. 운영자 인증은 구글이 하고, 백엔드 호출은 Edge Function 주소로
// 직접 나간다 — 브라우저가 Supabase 키를 가질 이유가 없다.
export type ProjectTarget = string

import { PROJECT_LIST, type ProjectConfig } from './projectList'

export type { ProjectConfig }

export const PROJECTS: ProjectConfig[] = [
  ...PROJECT_LIST,
  // 가짜 데이터 화면에서 "새 프로젝트 만들기"를 볼 수 있게 대기 프로젝트를 하나 둔다. 일반 빌드에서는 빠진다.
  ...(__MOCK__ ? [{ key: 'standby', url: '', color: '#0f766e' }] : []),
]

const STORAGE_KEY = 'tb_project_target'

const isTarget = (v: string | null): v is ProjectTarget => PROJECTS.some((p) => p.key === v)

// 탭마다 다른 게임을 열 수 있으므로 지금 게임은 탭 저장소(sessionStorage)가 정한다.
// 브라우저 공용 저장소는 "새 탭을 열 때 처음 고를 게임"으로만 쓴다 — 공용 값을 읽으면
// 다른 탭에서 고른 게임이 이 탭의 확인 창·새로고침에 섞여 든다.
export function getTarget(): ProjectTarget {
  try {
    const tab = window.sessionStorage.getItem(STORAGE_KEY)
    if (isTarget(tab)) return tab
    const last = window.localStorage.getItem(STORAGE_KEY)
    if (isTarget(last)) return last
  } catch {
    // 저장소가 막힌 브라우저는 첫 게임으로.
  }
  return PROJECTS[0]!.key
}

export function setTarget(t: ProjectTarget): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, t)
    window.localStorage.setItem(STORAGE_KEY, t)
  } catch {
    // 저장이 막혀도 이번 화면에서는 App 상태가 게임을 들고 있다.
  }
}

export function getProject(t: ProjectTarget): ProjectConfig {
  const found = PROJECTS.find((p) => p.key === t)
  if (!found) throw new Error(`알 수 없는 프로젝트: ${t}`)
  return found
}

// 고객센터 웹 페이지(Admin~/support). SDK 의 SupabaseSettings.customerCenterUrl 기본값과 같다.
export const SUPPORT_PAGE_ORIGIN = 'https://truebase-support.pages.dev'

/** 게임 밖에서 여는 고객센터 주소. 백엔드 주소를 모르면 null. */
export function supportPageUrl(t: ProjectTarget): string | null {
  try {
    const ref = new URL(getProject(t).url).hostname.split('.')[0]
    return ref ? `${SUPPORT_PAGE_ORIGIN}/?p=${ref}` : null
  } catch {
    return null
  }
}

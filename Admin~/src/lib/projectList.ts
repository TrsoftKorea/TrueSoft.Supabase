// 프로젝트 목록 — 하나뿐인 원본은 Admin~/projects.json 이다. 콘솔 화면(projectTarget.ts)과 AI 연결 서버(hub/lib/projects.ts)가
// 이 파일을 함께 가져다 쓴다. 새 프로젝트(대기 프로젝트 포함)는 그 json 에 { key, url } 한 줄을 더한다 — Tools~/StandbyProject 가 더한다.
// 그 프로젝트의 키는 주소의 프로젝트 ref 다. 처음 두 게임은 이 방식 전부터 있어 키 이름을 그대로 둔다
// (브라우저에 남은 로그인 표·고른 게임이 그 키로 저장돼 있다).
// import.meta 같은 빌드 전용 문법을 쓰지 않는다(hub 도 이 파일을 가져온다).
import list from '../../projects.json'

export type ProjectConfig = {
  key: string
  url: string
  /**
   * 화면 상단 띠·확인 창에 쓰는 게임 기본색. 운영 콘솔 "설정 › 프로젝트 정보"에서 바꾸면 그 값이 이긴다(lib/projectLook).
   * 이름은 기본값을 두지 않는다 — 운영자가 프로젝트 정보에서 정한 이름만 쓴다.
   * 흰 글자가 얹히므로 흰색과 4.5:1 이상 대비가 나야 한다.
   */
  color: string
}

// json 에 색이 없는 프로젝트의 기본색. 색은 콘솔 "설정 › 프로젝트 정보"에서 정한다.
const DEFAULT_COLOR = '#0f766e'

type Entry = { key?: unknown; url?: unknown; color?: unknown }

function readProjects(raw: readonly Entry[]): ProjectConfig[] {
  const out: ProjectConfig[] = []
  for (const e of raw) {
    const key = typeof e.key === 'string' ? e.key.trim() : ''
    const url = typeof e.url === 'string' ? e.url.trim().replace(/\/+$/, '') : ''
    // 꼴이 틀린 줄은 뺀다 — 한 줄이 틀렸다고 콘솔 전체가 안 뜨면 안 된다.
    if (!key || !/^https:\/\//.test(url) || out.some((p) => p.key === key)) continue
    out.push({ key, url, color: typeof e.color === 'string' && e.color ? e.color : DEFAULT_COLOR })
  }
  return out
}

export const PROJECT_LIST: ProjectConfig[] = readProjects(list as readonly Entry[])

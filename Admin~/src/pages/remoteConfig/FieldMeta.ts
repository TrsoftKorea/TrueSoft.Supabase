import { REMOTE_FIELD_DESCRIPTION_MAX } from '../../lib/fieldDescription'

/** 키 값(JSON) 안 필드의 설명·차례. 배열 차례가 같은 부모 아래 필드의 차례, 중첩은 점으로 이은 path. */
export type FieldMeta = { path: string; description?: string | null }

export const FIELD_DESCRIPTION_MAX = REMOTE_FIELD_DESCRIPTION_MAX
export const FIELD_META_MAX = 500

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const join = (parent: string, name: string) => (parent ? `${parent}.${name}` : name)
const splitPath = (path: string) => {
  const i = path.lastIndexOf('.')
  return i < 0 ? { parent: '', name: path } : { parent: path.slice(0, i), name: path.slice(i + 1) }
}

/**
 * 차례를 정하지 않은 필드의 차례 — 글자 코드순. 에디터 클래스 생성기(RemoteConfigClassGenerator, StringComparer.Ordinal)와
 * 같은 비교라 콘솔과 생성 클래스의 필드 차례가 같다. localeCompare 는 언어 규칙을 따라 대소문자·밑줄 차례가 갈린다.
 */
export const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** 한 부모 아래 필드 차례 — 적어 둔 차례가 먼저, 나머지는 글자 코드순. 값에 없는 path 는 무시. 맨 위의 __meta 는 숨긴다. */
function childOrder(obj: Record<string, unknown>, parent: string, meta: FieldMeta[]): string[] {
  const names = Object.keys(obj).filter((k) => !(parent === '' && k === '__meta'))
  const present = new Set(names)
  const listed: string[] = []
  for (const m of meta) {
    const { parent: p, name } = splitPath(m.path)
    if (p === parent && present.has(name) && !listed.includes(name)) listed.push(name)
  }
  return [...listed, ...names.filter((n) => !listed.includes(n)).sort(byCodeUnit)]
}

export type FieldRow = { path: string; name: string; parent: string; depth: number; value: unknown; hasChildren: boolean }

/** 값 안 필드 전체(중첩 포함)를 정한 차례로 펼친다. 배열은 안으로 들어가지 않고 필드 하나로 본다. */
export function fieldRows(value: Record<string, unknown>, meta: FieldMeta[] | null | undefined): FieldRow[] {
  const rows: FieldRow[] = []
  const walk = (obj: Record<string, unknown>, parent: string, depth: number) => {
    for (const name of childOrder(obj, parent, meta ?? [])) {
      const v = obj[name]
      const path = join(parent, name)
      const hasChildren = isObj(v) && Object.keys(v).length > 0
      rows.push({ path, name, parent, depth, value: v, hasChildren })
      if (hasChildren) walk(v as Record<string, unknown>, path, depth + 1)
    }
  }
  walk(value, '', 0)
  return rows
}

export function descriptionAt(meta: FieldMeta[] | null | undefined, path: string): string | null {
  return meta?.find((m) => m.path === path)?.description || null
}

/** 값 안 필드의 path 전부(중첩 포함, 맨 위 __meta 제외). */
export function fieldPaths(value: Record<string, unknown> | null | undefined): Set<string> {
  return new Set(value ? fieldRows(value, null).map((r) => r.path) : [])
}

/**
 * 화면 차례(rows)와 설명으로 저장할 목록을 만든다. 설명이 빈 필드도 차례를 남기려고 path 만 넣는다.
 * 화면 밖 옛 항목은 keep(게시된 값에 있는 필드 — 대기 값에서 지웠지만 아직 게시 전인 것)에 있을 때만 뒤에 남긴다.
 * 게시된 값에도 대기 값(rows)에도 없는 필드는 버린다 — 남기면 한도까지 쌓이고, 같은 이름으로 다시 만들면 옛 설명이 되살아난다.
 */
export function metaFrom(rows: FieldRow[], descriptions: Record<string, string | null>, old: FieldMeta[] | null | undefined, keep: Set<string>): FieldMeta[] {
  const shown = new Set(rows.map((r) => r.path))
  const next: FieldMeta[] = rows.map((r) => {
    const d = (descriptions[r.path] ?? '').trim()
    return d ? { path: r.path, description: d } : { path: r.path }
  })
  for (const m of old ?? []) if (!shown.has(m.path) && keep.has(m.path)) next.push(m)
  return next
}

/** 같은 부모 안에서 from 을 to 자리로 옮긴다 — 그 아래 필드도 함께 간다. 부모가 다르면 null. */
export function moveField(rows: FieldRow[], from: string, to: string): FieldRow[] | null {
  const a = rows.find((r) => r.path === from)
  const b = rows.find((r) => r.path === to)
  if (!a || !b || a.parent !== b.parent || a.path === b.path) return null
  const block = (path: string) => rows.filter((r) => r.path === path || r.path.startsWith(path + '.'))
  const moving = block(from)
  const rest = rows.filter((r) => !moving.includes(r))
  const siblings = rows.filter((r) => r.parent === a.parent).map((r) => r.path)
  const down = siblings.indexOf(from) < siblings.indexOf(to)
  // 아래로 끌면 그 필드(와 하위) 뒤, 위로 끌면 그 앞에 놓는다.
  const anchor = down ? block(to).at(-1)! : b
  const at = rest.indexOf(anchor) + (down ? 1 : 0)
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)]
}

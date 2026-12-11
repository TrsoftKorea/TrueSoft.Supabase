// admin-api 의 action 마다 받는 인자를 코드에서 뽑아 ai-action-params.ts 로 쓴다 — AI 연결의 describe_actions 가 읽는다.
// 손으로 적으면 인자를 바꿀 때 설명만 낡는다. --check 면 쓰지 않고 지금 파일과 다르면 실패한다(작업 끝 검사가 부른다).
//
// 뽑는 꼴: str(params, "k") 필수 글자 · optStr 선택 글자 · bool 참/거짓 · intInRange 정수(범위) · params["k"]·params.k 그 밖.
// case 블록 안에서만 찾는다. 블록이 다른 함수에 params 를 넘기면 그 함수 안은 못 본다 — via 에 그 함수 이름을 남긴다.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dir = path.join(root, 'supabase', 'functions', 'admin-api')
const src = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8')
const out = path.join(dir, 'ai-action-params.ts')

// case "a": 부터 다음 case "…": 또는 default: 까지를 그 action 의 블록으로 본다. 같은 블록에 case 가 여럿이면 모두 같은 인자.
const lines = src.split(/\r?\n/)
const blocks = new Map()
let current = []
let body = []
const flush = () => {
  for (const a of current) blocks.set(a, (blocks.get(a) ?? '') + body.join('\n'))
  current = []
  body = []
}
for (const line of lines) {
  const m = line.match(/^\s*case "([a-zA-Z]+\.[a-zA-Z.]+)":/)
  if (m) {
    if (body.some((l) => l.trim() !== '' && !/^\s*\/\//.test(l))) flush()
    current.push(m[1])
    continue
  }
  if (/^\s*default:/.test(line)) {
    flush()
    continue
  }
  if (current.length) body.push(line)
}
flush()

// 블록이 `...도우미(params)` 로 인자 묶음을 펼치는 도우미(sortArgs 등)는 본문이 짧은 인자 변환이라 그 안의 읽기를 그 action 인자로 센다.
// 도우미 정의(`const 이름 = (params…) => …;` 한 덩어리)를 못 찾으면 실패한다 — 조용히 빠지면 그 인자가 설명에서 사라진다.
const spreadHelper = (name) => {
  const start = src.search(new RegExp(`\\nconst ${name} = \\(params\\b`))
  if (start < 0) throw new Error(`[gen-ai-params] 펼친 도우미 ${name} 의 정의를 index.ts 에서 못 찾았다`)
  // 정의의 끝 — 괄호·중괄호 밖에서 처음 만나는 「;」. 한 줄 도우미도 여러 줄 도우미도 같은 방법으로 끊는다.
  let depth = 0, q = null
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]
    if (q) { if (c === q && src[i - 1] !== '\\') q = null; continue }
    if (c === '"' || c === "'" || c === '`') q = c
    else if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (c === ';' && depth === 0) return src.slice(start, i + 1)
  }
  throw new Error(`[gen-ai-params] 펼친 도우미 ${name} 의 정의 끝(;)을 못 찾았다`)
}

// 줄 수 범위는 index.ts 의 상수에서 읽는다 — 여기 숫자를 따로 적으면 서버만 바뀌었을 때 설명이 낡는다.
const constNum = (name) => {
  const m = src.match(new RegExp(`\\nconst ${name} = (\\d+);`))
  if (!m) throw new Error(`[gen-ai-params] index.ts 에서 ${name} 을 못 찾았다 — 줄 수 범위를 설명에 못 싣는다`)
  return Number(m[1])
}
const PAGE_SIZE_RANGE = `integer ${constNum('PAGE_SIZE_MIN')}~${constNum('PAGE_SIZE_MAX')}`
for (const [action, text] of blocks) {
  const helpers = [...new Set([...text.matchAll(/\.\.\.([a-zA-Z]\w*)\(params\)/g)].map((m) => m[1]))]
  if (helpers.length) blocks.set(action, text + '\n' + helpers.map(spreadHelper).join('\n'))
}

const params = {}
for (const [action, text] of [...blocks].sort(([a], [b]) => a.localeCompare(b))) {
  const found = new Map()
  const put = (k, v) => { if (!found.has(k)) found.set(k, v) }
  for (const m of text.matchAll(/\bstr\(params, "(\w+)"\)/g)) put(m[1], 'string')
  for (const m of text.matchAll(/\boptStr\(params, "(\w+)"\)/g)) put(m[1], 'string?')
  for (const m of text.matchAll(/\bbool\(params, "(\w+)"\)/g)) put(m[1], 'boolean?')
  for (const m of text.matchAll(/\bintInRange\(params, "(\w+)", "[^"]*", (-?\d+), (-?\d+)\)/g)) put(m[1], `integer ${m[2]}~${m[3]}`)
  if (/\bpageSizeOf\(params\b/.test(text)) put('pageSize', PAGE_SIZE_RANGE)
  for (const m of text.matchAll(/\bparams\["(\w+)"\]|\bparams\.(\w+)\b/g)) put(m[1] ?? m[2], 'any')
  // 메서드(db.rpc(…, params) 등)는 빼고 이 파일의 함수만 — 점 뒤에 붙은 이름은 보지 않는다.
  const via = [...new Set([...text.matchAll(/(?<![.\w])([a-zA-Z]\w+)\([^)]*\bparams\b/g)].map((m) => m[1]))]
    .filter((f) => !['str', 'optStr', 'bool', 'intInRange', 'redactParams', 'json', 'legacyParam', 'legacyStr', 'pageSizeOf'].includes(f))
  params[action] = { params: Object.fromEntries(found), ...(via.length ? { via } : {}) }
}

const text = `// 자동 생성 — scripts/gen-ai-params.mjs 가 index.ts 에서 뽑는다. 손으로 고치지 않는다.
// 값의 꼴: "string" 필수 글자 · "string?" 선택 글자 · "boolean?" 참이면 켜짐 · "integer a~b" 정수 · "any" 꼴을 코드가 따로 본다.
// via: 인자를 넘겨받는 함수 — 그 안에서 읽는 인자는 여기 없다.
export const AI_ACTION_PARAMS: Record<string, { params: Record<string, string>; via?: string[] }> = ${JSON.stringify(params, null, 2)};
`

if (process.argv.includes('--check')) {
  const now = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').replace(/\r\n/g, '\n') : ''
  if (now !== text) {
    console.error('[gen-ai-params] ai-action-params.ts 가 index.ts 와 다르다 — node scripts/gen-ai-params.mjs 로 다시 만든다.')
    process.exit(1)
  }
  console.log(`[gen-ai-params] 최신 — action ${Object.keys(params).length}개`)
} else {
  fs.writeFileSync(out, text)
  console.log(`[gen-ai-params] action ${Object.keys(params).length}개를 썼다.`)
}

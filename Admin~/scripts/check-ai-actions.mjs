// AI 연결 허용 목록(supabase/functions/admin-api/ai-actions.ts)과 admin-api 의 action 이 맞는지 본다.
//   - admin-api 의 조회 action 은 전부 AI_READ 또는 AI_READ_EXCLUDED 중 하나에 있어야 한다 — 새 조회가 저절로 AI 에 열리지도,
//     정하지 않은 채 빠지지도 않게.
//   - 목록에 있는 이름은 admin-api 에 실제로 있어야 한다(오타·지운 action).
//   - AI_CHANGE 에 조회 이름이 섞이지 않고, AI_READ 에 변경 이름이 섞이지 않는다(운영 기록 판정과 어긋나지 않게).
//   - ai-action-params.ts 가 최신이다(gen-ai-params --check).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dir = path.join(root, 'supabase', 'functions', 'admin-api')
const index = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8')
const policy = fs.readFileSync(path.join(dir, 'ai-actions.ts'), 'utf8')

const actions = new Set([...index.matchAll(/case "([a-zA-Z]+\.[a-zA-Z.]+)":/g)].map((m) => m[1]))
const readSrc = index.match(/const READ_ACTION =\s*\n?\s*(\/.+\/);/)
if (!readSrc) {
  console.error('[check-ai] index.ts 에서 READ_ACTION 을 찾지 못했다 — 이름이 바뀌었으면 이 검사도 고친다.')
  process.exit(1)
}
const READ = new RegExp(readSrc[1].slice(1, -1))

function keysOf(name) {
  const m = policy.match(new RegExp(`export const ${name}: Record<string, string> = \\{([\\s\\S]*?)\\n\\}`))
  if (!m) {
    console.error(`[check-ai] ai-actions.ts 에서 ${name} 을 찾지 못했다.`)
    process.exit(1)
  }
  return [...m[1].matchAll(/^\s*'([^']+)':/gm)].map((x) => x[1])
}
const aiRead = keysOf('AI_READ')
const aiExcluded = keysOf('AI_READ_EXCLUDED')
const aiChange = keysOf('AI_CHANGE')
const aiApproval = keysOf('AI_APPROVAL')
const aiChangeExcluded = keysOf('AI_CHANGE_EXCLUDED')
const player = policy.match(/AI_PLAYER_ACTION = '([^']+)'/)?.[1]

const problems = []
// 대조군: 목록이 비었으면 파싱이 깨진 것이다.
if (aiRead.length < 10 || aiChange.length < 5 || actions.size < 50 || !player) problems.push(`목록을 제대로 읽지 못했다(조회 ${aiRead.length}·변경 ${aiChange.length}·action ${actions.size})`)

for (const a of [...aiRead, ...aiExcluded, ...aiChange, ...aiApproval, ...aiChangeExcluded, player]) {
  if (a && !actions.has(a)) problems.push(`${a} — admin-api 에 없는 action`)
}
for (const a of actions) {
  if (a.startsWith('auth.')) continue
  if (READ.test(a) && !aiRead.includes(a) && !aiExcluded.includes(a)) {
    problems.push(`${a} — 조회인데 AI_READ·AI_READ_EXCLUDED 어디에도 없다. AI 에 열지 정해 한쪽에 더한다`)
  }
  // 변경은 바로 실행(AI_CHANGE)·승인 대기(AI_APPROVAL)·AI 불가(AI_CHANGE_EXCLUDED) 중 하나로 정해야 한다.
  if (!READ.test(a) && a !== player && ![...aiChange, ...aiApproval, ...aiChangeExcluded].includes(a)) {
    problems.push(`${a} — 변경인데 AI_CHANGE·AI_APPROVAL·AI_CHANGE_EXCLUDED 어디에도 없다. 플레이어에게 바로 닿으면 승인 대기로`)
  }
}
for (const a of aiRead) if (!READ.test(a)) problems.push(`${a} — AI_READ 에 있지만 조회 이름(READ_ACTION)이 아니다`)
for (const a of [...aiChange, ...aiApproval, ...aiChangeExcluded, player]) if (a && READ.test(a)) problems.push(`${a} — 변경 목록에 조회 이름이 있다`)
const dup = [...aiRead, ...aiExcluded, ...aiChange, ...aiApproval, ...aiChangeExcluded].filter((a, i, all) => all.indexOf(a) !== i)
for (const a of dup) problems.push(`${a} — 두 목록에 함께 있다`)

// 승인 화면(AiPending.tsx 의 REQUEST_FIELDS)이 승인 대상 action 의 실제 인자를 전부 이름 붙여 보이는지 — 빠지면 승인하는 사람이
// 실행될 값을 못 보고, 없는 인자면 이름을 잘못 적은 것이다(실제 인자는 이름 없이 뒤에 붙는다).
const pageSrc = fs.readFileSync(path.join(root, 'src', 'pages', 'AiPending.tsx'), 'utf8')
const fieldsBlock = pageSrc.match(/export const REQUEST_FIELDS[^=]*= \{([\s\S]*?)\n\}/)
const paramsSrc = fs.readFileSync(path.join(dir, 'ai-action-params.ts'), 'utf8')
let actionParams = null
try { actionParams = JSON.parse(paramsSrc.replace(/^[\s\S]*?= /, '').replace(/;\s*$/, '')) } catch { /* 아래에서 알린다 */ }
if (!fieldsBlock || !actionParams) {
  problems.push('AiPending.tsx 의 REQUEST_FIELDS 나 ai-action-params.ts 를 읽지 못했다 — 이름·꼴이 바뀌었으면 이 검사도 고친다')
} else {
  const shown = Object.fromEntries([...fieldsBlock[1].matchAll(/^\s*'([^']+)': \{(.*)\},?\s*$/gm)].map((m) => [m[1], [...m[2].matchAll(/(\w+): '/g)].map((x) => x[1])]))
  const named = keysOf('AI_APPROVAL_LABEL')
  // 대조군: 읽은 action 수가 승인 대상 수와 같아야 한다 — 꼴이 바뀌어 0개를 읽고 통과하지 않게.
  if (Object.keys(shown).length < aiApproval.length) problems.push(`REQUEST_FIELDS 를 ${Object.keys(shown).length}개만 읽었다(승인 대상 ${aiApproval.length + 1}개) — 한 action 을 한 줄로 쓴다`)
  for (const a of [...aiApproval, player]) {
    if (!named.includes(a)) problems.push(`${a} — 승인 대상인데 ai-actions.ts AI_APPROVAL_LABEL 에 이름이 없다(승인 화면·안내 글에 빠진다)`)
    const fields = shown[a]
    const real = actionParams[a]
    if (!fields) { problems.push(`${a} — 승인 대상인데 AiPending.tsx REQUEST_FIELDS 에 없다(승인 화면에 인자 이름이 안 붙는다)`); continue }
    if (!real) { problems.push(`${a} — ai-action-params.ts 에 인자 목록이 없다(gen-ai-params 를 다시 돌린다)`); continue }
    if (real.via?.length) problems.push(`${a} — 인자를 넘겨받는 함수(${real.via.join(', ')})가 있어 실제 인자를 다 셀 수 없다. 승인 대상은 case 안에서 인자를 직접 읽는다`)
    for (const k of Object.keys(real.params)) if (!fields.includes(k)) problems.push(`${a} — 인자 ${k} 가 승인 화면(REQUEST_FIELDS)에 없다`)
    for (const k of fields) if (!Object.hasOwn(real.params, k)) problems.push(`${a} — REQUEST_FIELDS 의 ${k} 는 실제 인자가 아니다`)
  }
  for (const a of Object.keys(shown)) if (a !== player && !aiApproval.includes(a)) problems.push(`${a} — REQUEST_FIELDS 에 있지만 승인 대상이 아니다`)
  for (const a of named) if (a !== player && !aiApproval.includes(a)) problems.push(`${a} — AI_APPROVAL_LABEL 에 있지만 승인 대상이 아니다`)
}

// AI·운영자에게 보이는 안내 글은 승인 대상 목록을 손으로 적지 않고 AI_APPROVAL_LABEL 에서 만든다 — 손으로 적으면 목록을 바꿀 때 글만 낡는다.
for (const [file, token] of [
  ['src/pages/OAuthAuthorize.tsx', 'AI_APPROVAL_LABEL'],
  ['src/pages/AiPending.tsx', 'AI_APPROVAL_LABEL'],
  ['hub/functions/mcp.ts', 'approvalSummary()'],
  ['hub/lib/tools.ts', 'approvalSummary()'],
]) {
  let src = ''
  try { src = fs.readFileSync(path.join(root, file), 'utf8') } catch { problems.push(`${file} 를 읽지 못했다 — 옮겼으면 이 검사도 고친다`); continue }
  if (!src.includes(token)) problems.push(`${file} — 승인 대상 안내를 ${token} 로 만들지 않는다(손으로 적은 목록은 낡는다)`)
}

// 데이터 로그 「바뀐 필드」 최대 수 — 서버가 거절하는 수와 화면이 막는 수가 같아야 한다.
{
  const server = index.match(/const DATA_LOG_FIELDS_MAX = (\d+);/)?.[1]
  const screen = fs.readFileSync(path.join(root, 'src', 'pages', 'DataLogs.tsx'), 'utf8').match(/const FIELDS_MAX = (\d+)/)?.[1]
  if (!server || !screen) problems.push('바뀐 필드 최대 수(index.ts DATA_LOG_FIELDS_MAX · DataLogs.tsx FIELDS_MAX)를 찾지 못했다')
  else if (server !== screen) problems.push(`바뀐 필드 최대 수가 서버 ${server} · 화면 ${screen} 로 다르다`)
}

// 손으로 쓴 인자 설명(ai-action-notes.ts) — 승인 대상의 "any" 인자는 설명이 있어야 AI 가 짐작하지 않는다.
// 설명이 실제 인자가 아닌 이름을 가리켜도 문제로 본다(인자 이름이 바뀌면 설명만 남는다).
if (actionParams) {
  const notesSrc = fs.readFileSync(path.join(dir, 'ai-action-notes.ts'), 'utf8')
  const keysIn = (body) => [...body.matchAll(/^\s*(\w+):/gm)].map((m) => m[1])
  const consts = Object.fromEntries([...notesSrc.matchAll(/^const (\w+) = \{([\s\S]*?)\n\}/gm)].map((m) => [m[1], keysIn(m[2])]))
  const table = notesSrc.match(/export const AI_ACTION_NOTES[^=]*= \{([\s\S]*)\n\}/)?.[1] ?? ''
  const notes = Object.fromEntries([...table.matchAll(/^ {2}'([^']+)': \{([\s\S]*?)^ {2}\},/gm)].map((m) => [
    m[1], [...keysIn(m[2]), ...[...m[2].matchAll(/\.\.\.(\w+)/g)].flatMap((x) => consts[x[1]] ?? [])],
  ]))
  // 대조군: 표를 하나도 못 읽고 통과하지 않게.
  if (!notes['mails.send']?.includes('items')) problems.push('ai-action-notes.ts 를 읽지 못했다(mails.send 의 items 가 안 보인다) — 꼴이 바뀌었으면 이 검사도 고친다')
  for (const [a, keys] of Object.entries(notes)) {
    const real = actionParams[a]
    if (!real) { problems.push(`ai-action-notes.ts 의 ${a} 는 action 이 아니다`); continue }
    for (const k of keys) if (!Object.hasOwn(real.params, k)) problems.push(`ai-action-notes.ts ${a} 의 ${k} 는 실제 인자가 아니다`)
  }
  for (const a of [...aiApproval, player]) {
    for (const [k, t] of Object.entries(actionParams[a]?.params ?? {})) {
      if (t === 'any' && !notes[a]?.includes(k)) problems.push(`${a} — 인자 ${k} 의 꼴이 "any" 인데 ai-action-notes.ts 에 설명이 없다(허용 값·형식·예시)`)
    }
  }

  // 서버가 「p_x not in (…)」 로 값을 거르는 인자는 설명에 그 값이 전부 있어야 한다 — 없으면 AI 가 짐작하다 거절당한다.
  // action → 부르는 DB 함수(index.ts 의 case 본문) → 그 함수 본문의 not in 목록.
  const sql = fs.readFileSync(path.join(root, '..', 'Samples~', 'DatabaseSetup', 'SQL', 'player', 'install.sql'), 'utf8')
  const fnBody = (name) => {
    const at = sql.lastIndexOf(`create or replace function public.${name}(`)
    if (at < 0) return ''
    const end = sql.indexOf('$$;', at)
    return sql.slice(at, end < 0 ? undefined : end)
  }
  const blockText = (a) => {
    const m = table.match(new RegExp(`^ {2}'${a.replace(/\./g, '\\.')}': \\{([\\s\\S]*?)^ {2}\\},`, 'm'))
    if (!m) return ''
    return m[1] + [...m[1].matchAll(/\.\.\.(\w+)/g)].map((x) => notesSrc.match(new RegExp(`^const ${x[1]} = \\{([\\s\\S]*?)\\n\\}`, 'm'))?.[1] ?? '').join('\n')
  }
  // 같은 인자가 스프레드와 직접 둘 다 있으면 뒤(직접)가 이긴다 — 객체 리터럴과 같은 순서로 마지막 것을 고른다.
  const noteOf = (a, k) => {
    const text = blockText(a)
    const own = table.match(new RegExp(`^ {2}'${a.replace(/\./g, '\\.')}': \\{([\\s\\S]*?)^ {2}\\},`, 'm'))?.[1] ?? ''
    for (const src of [own, text]) {
      const lit = [...src.matchAll(new RegExp(`^\\s*${k}:\\s*(['\`])([\\s\\S]*?)\\1,?\\s*$`, 'gm'))].pop()?.[2]
      if (lit !== undefined) return lit
      const id = [...src.matchAll(new RegExp(`^\\s*${k}:\\s*(\\w+),?\\s*$`, 'gm'))].pop()?.[1]
      if (id) return notesSrc.match(new RegExp(`^const ${id} = '(.*)'\\s*$`, 'm'))?.[1] ?? ''
    }
    return undefined
  }
  const cases = [...index.matchAll(/case "([a-zA-Z]+\.[a-zA-Z.]+)":([\s\S]*?)(?=\n\s*case "|\n\s*default:)/g)]
  let enumSeen = 0
  for (const [, a, body] of cases) {
    if (!(aiRead.includes(a) || aiChange.includes(a) || aiApproval.includes(a) || a === player)) continue
    const argOf = Object.fromEntries([...body.matchAll(/(p_\w+):\s*\w+\(params,\s*"(\w+)"\)/g)].map((m) => [m[1], m[2]]))
    for (const [, fn] of body.matchAll(/db\.rpc\("(\w+)"/g)) {
      for (const [, p, list] of fnBody(fn).matchAll(/\b(p_\w+) not in \(([^)]*)\)/g)) {
        const k = argOf[p]
        if (!k) continue
        enumSeen++
        const values = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1])
        const note = noteOf(a, k) ?? ''
        const missing = values.filter((v) => !note.includes(v))
        if (missing.length) problems.push(`${a} — 인자 ${k} 는 서버(${fn})가 ${values.join('·')} 만 받는데 ai-action-notes.ts 설명에 ${missing.join('·')} 가 없다`)
      }
    }
  }
  // 대조군: schema.stage 의 feature·action 은 반드시 걸린다.
  if (enumSeen < 2) problems.push('서버 허용 값 검사가 schema.stage 의 feature·action 을 못 찾았다 — install.sql·index.ts 꼴이 바뀌었으면 이 검사도 고친다')
}

// AI 가 읽는 설명 글의 옛 용어 — 화면·문서와 같은 말을 쓴다. 대상 낱말만 막는다(「판정」·「게시판」은 통과).
{
  const OLD = [
    [/(?<![가-힣])판(?=[\s'"·)]|$|[을이은의과])/u, '판 → 버전'],
    [/(?<![가-힣「])운영\s*계정(?!」)/u, '운영 계정 → 테스트 플레이어'],
  ]
  for (const file of ['supabase/functions/admin-api/ai-actions.ts', 'supabase/functions/admin-api/ai-action-notes.ts', 'hub/lib/tools.ts', 'hub/functions/mcp.ts']) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
      for (const [re, fix] of OLD) if (re.test(line)) problems.push(`${file}:${i + 1} — 옛 용어(${fix})`)
    })
  }
}

const gen = spawnSync(process.execPath, [path.join(root, 'scripts', 'gen-ai-params.mjs'), '--check'], { encoding: 'utf8' })
if (gen.status !== 0) problems.push((gen.stderr || gen.stdout || 'gen-ai-params --check 실패').trim())

if (problems.length) {
  console.error(`[check-ai] AI 연결 허용 목록 문제 ${problems.length}건:`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log(`[check-ai] 통과 — 조회 ${aiRead.length} · 제외 ${aiExcluded.length} · 변경 ${aiChange.length} · 승인 대기 ${aiApproval.length} + 플레이어 수정 1 · 변경 불가 ${aiChangeExcluded.length} (admin-api action ${actions.size})`)

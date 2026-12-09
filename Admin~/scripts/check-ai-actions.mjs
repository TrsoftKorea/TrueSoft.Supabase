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

const gen = spawnSync(process.execPath, [path.join(root, 'scripts', 'gen-ai-params.mjs'), '--check'], { encoding: 'utf8' })
if (gen.status !== 0) problems.push((gen.stderr || gen.stdout || 'gen-ai-params --check 실패').trim())

if (problems.length) {
  console.error(`[check-ai] AI 연결 허용 목록 문제 ${problems.length}건:`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log(`[check-ai] 통과 — 조회 ${aiRead.length} · 제외 ${aiExcluded.length} · 변경 ${aiChange.length} · 승인 대기 ${aiApproval.length} + 플레이어 수정 1 · 변경 불가 ${aiChangeExcluded.length} (admin-api action ${actions.size})`)

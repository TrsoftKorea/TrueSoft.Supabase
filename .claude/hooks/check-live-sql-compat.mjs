#!/usr/bin/env node
// 라이브 DB 에 SQL 을 적용하기 직전, 이미 깔린 게임이 부르는 함수·칸을 깨뜨리는지 본다(SdkAudit R23).
// 작업 끝의 검사는 적용된 뒤라 늦다 — 서버는 적용 즉시 전원에게 바뀐다.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
const sql = input.tool_input?.query
// execute_sql 은 대부분 조회다. 구조를 바꾸는 글자가 있을 때만 본다.
if (typeof sql !== 'string' || !/\b(create|alter|drop|grant|revoke)\b/i.test(sql)) process.exit(0)

const project = process.env.CLAUDE_PROJECT_DIR || process.cwd()

// install.sql 의 한 구간만 떼어 올리면 「revoke all … from public, anon, authenticated」만 실리고
// 그 함수를 플레이어에게 다시 여는 grant(24절 등 다른 곳)는 빠진다 — 2026-11-25 두 게임에서 몇 분간 권한이 빠졌다.
// 회수하는 함수 중 install.sql 이 anon·authenticated 에 grant 하는 것이 있는데 같은 SQL 에 그 grant 가 없으면 막는다.
const fnName = (s) => (s.match(/on\s+function\s+([\w."]+)\s*\(/i)?.[1] || '').replace(/"/g, '').replace(/^public\./i, '').toLowerCase()
const stmts = (text) => text.replace(/--[^\n]*/g, '').split(';').map((s) => s.replace(/\s+/g, ' ').trim())
const clientGrants = (text) => new Set(stmts(text)
  .filter((s) => /^grant\s+(execute|all)\b.*\bon\s+function\b.*\bto\b.*\b(anon|authenticated)\b/i.test(s))
  .map(fnName).filter(Boolean))
const revoked = [...new Set(stmts(sql)
  .filter((s) => /^revoke\b.*\bon\s+function\b.*\bfrom\b.*\b(public|anon|authenticated)\b/i.test(s))
  .map(fnName).filter(Boolean))]
if (revoked.length) {
  let canonical = null
  try { canonical = clientGrants(readFileSync(join(project, 'Samples~', 'DatabaseSetup', 'SQL', 'player', 'install.sql'), 'utf8')) } catch {}
  if (canonical) {
    const here = clientGrants(sql)
    const lost = revoked.filter((f) => canonical.has(f) && !here.has(f))
    if (lost.length) {
      process.stderr.write(`라이브 적용을 막았습니다 — 이 SQL 은 플레이어가 부르는 함수의 권한을 회수만 하고 다시 열지 않습니다: ${lost.join(', ')}\n`
        + 'install.sql 에서 그 함수의 grant execute … to anon/authenticated 줄(24절 포함)을 같은 SQL 에 함께 넣으세요.\n')
      process.exit(2)
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'live-sql-'))
const file = join(dir, 'migration.sql')
try {
  writeFileSync(file, sql)
  const r = spawnSync('dotnet', ['run', '--project', join(project, 'Tools~', 'SdkAudit'), '--', '--check-migration', file], {
    cwd: project,
    encoding: 'utf8',
    timeout: 110000,
  })
  if (r.status === 2) {
    process.stderr.write('라이브 적용을 막았습니다 — 이미 깔린 게임이 실패합니다.\n' + r.stdout)
    process.exit(2)
  }
  if (r.status !== 0) {
    // 검사기가 안 돌았다고 적용을 막으면 긴급 수정까지 막힌다. 대신 안 봤다는 사실을 남긴다.
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: `옛 빌드 호환 검사를 돌리지 못했습니다(코드 ${r.status}). 이 SQL 은 호환 확인 없이 적용됩니다 — 사용자에게 알리세요. ${(r.stdout || r.error?.message || '').slice(0, 300)}`,
      },
    }))
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

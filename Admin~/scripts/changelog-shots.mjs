// 「새 기능」(src/changelog.ts) 항목에 붙일 화면 그림을 가짜 데이터 미리보기(4174)에서 찍는다.
// Edge 를 화면 없이 띄워 원격 조종(CDP)으로 화면을 열고, 고른 부분만 잘라 public/changelog-images/ 에 PNG 로 둔다.
//   node scripts/changelog-shots.mjs            — 아래 SHOTS 전부
//   node scripts/changelog-shots.mjs 2026-11-27 — 이름이 이 글자로 시작하는 것만
// 새 항목에 그림이 필요하면 SHOTS 에 하나 더하고 돌린 뒤, changelog.ts 의 그 항목 image 에 파일 이름을 적는다.
// 밝은 화면으로 찍는다(어두운 화면에서는 그림 테두리로 경계를 보인다). 파일 하나가 200KB 를 넘으면 실패로 알린다.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, '..', 'public', 'changelog-images')
const BASE = 'http://localhost:4174'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const PORT = 9333
const MAX_BYTES = 200 * 1024

// 페이지 안에서 쓰는 도우미 — 글자로 단추·카드를 찾는다.
const HELPERS = `
  window.__w = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__btn = (t) => [...document.querySelectorAll('button, a')].find((b) => b.innerText.trim() === t);
  window.__card = (t) => [...document.querySelectorAll('.rounded-lg')].filter((c) => c.innerText.includes(t)).sort((a, b) => a.innerText.length - b.innerText.length)[0];
  window.__go = async (p, ms = 2200) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); await __w(ms); };
`

// 찍기 직전 검사 — 고른 요소 위에 다른 것(창 뒤 어두운 막·떠 있는 창)이 덮였거나 불러오는 중 표시가 돌면 그 까닭, 없으면 null.
// 요소 안쪽 다섯 점에서 맨 위에 그려진 요소가 그 요소 안의 것인지 본다.
const COVER_CHECK = `
  const spinning = [...document.querySelectorAll('.animate-spin')].some((e) => e.getClientRects().length > 0);
  if (spinning) return '불러오는 중 표시가 남아 있습니다';
  for (const e of picked) {
    const r = e.getBoundingClientRect();
    for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const top = document.elementFromPoint(x, y);
      if (top && !e.contains(top)) return '찍을 부분 위에 다른 것이 덮여 있습니다(' + (top.className || top.tagName) + ')';
    }
  }
  return null;
`

/**
 * name: 파일 이름(날짜-짧은이름). go: 열 주소. setup: 연 뒤 할 일(선택). pick: 찍을 요소(여럿이면 감싸는 사각형).
 * 요소는 화면 안 글자로 찾는다 — 클래스가 바뀌어도 덜 깨지게.
 */
const SHOTS = [
  { name: '2026-12-11-buttons', go: '/settings?tab=access&sub=operators', pick: `__card('추가 시각')` },
  {
    name: '2026-12-11-page-size', go: '/purchases',
    pick: `__card('결제 확인 시각')`,
  },
  {
    name: '2026-12-10-time-sort', go: '/purchases',
    setup: `document.querySelector('button[title^="정렬 안 함"]').click(); await __w(400);`,
    pick: `__card('결제 확인 시각')`,
  },
  {
    name: '2026-12-10-ai-pending-bulk', go: '/ai-pending',
    setup: `const b = document.querySelectorAll('input[aria-label="고르기"]'); b[0].click(); b[1].click(); await __w(300);`,
    pick: `__card('채팅 공지')`,
  },
  { name: '2026-12-10-buttons', go: '/mails/records', pick: `__card('초기화')` },
  { name: '2026-12-09-font', go: '/mails/records', pick: `__card('점검 보상')` },
  {
    name: '2026-12-09-select', go: '/audit',
    setup: `document.querySelector('button[aria-haspopup=listbox]').click(); await __w(500);`,
    pick: `[document.querySelector('button[aria-haspopup=listbox]'), document.querySelector('[role=listbox]')]`,
  },
  {
    name: '2026-12-09-data-log-fields', go: '/data-logs',
    setup: `const i = document.querySelector('input[role=combobox]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const f of ['gold', 'level']) { i.focus(); set.call(i, f); i.dispatchEvent(new Event('input', { bubbles: true })); await __w(200);
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await __w(300); }
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); i.blur(); await __w(800);`,
    pick: `[__card('바뀐 필드'), __card('바뀌기 전 값')]`,
  },
  { name: '2026-12-09-ai-pending', go: '/ai-pending', pick: `__card('점검 보상')` },
  {
    name: '2026-12-09-audit-ai', go: '/audit', setup: `__btn('AI').click(); await __w(800);`,
    pick: `[__card('출처'), __card('withdrawalDelayDays')]`,
  },
  { name: '2026-12-04-purchase-products', go: '/purchase-products', pick: `__card('starter_bundle')` },
  { name: '2026-12-02-report-reasons', go: '/reports?tab=reasons', pick: `__card('받은 신고')` },
  {
    name: '2026-12-02-menu-counts', go: '/reports', setup: `await __w(800);`,
    pick: `[...document.querySelectorAll('aside nav button')].filter((b) => ['커뮤니티', '모니터링'].some((l) => b.innerText.includes(l))).map((b) => b.parentElement)`,
  },
  { name: '2026-12-02-player-reports', go: '/reports', pick: `__card('신고한 사람')` },
  { name: '2026-12-02-player-safety', go: '/players?account=a6&name=도적최', pick: `__card('사유별 받은 신고')` },
  { name: '2026-12-01-data-field-description', go: '/player-data-fields', pick: `__card('보유 영웅 목록')` },
  {
    name: '2026-11-30-remote-config-fields', go: '/remote-config',
    setup: `[...document.querySelectorAll('tbody tr')].find((r) => r.innerText.trim().startsWith('game')).click(); await __w(800);`,
    pick: `__card('최대 스태미나')`,
  },
  {
    name: '2026-11-30-remote-config-field-edit', go: '/remote-config',
    setup: `[...document.querySelectorAll('tbody tr')].find((r) => r.innerText.trim().startsWith('game')).click(); await __w(800);
      [...[...document.querySelectorAll('table')][1].querySelectorAll('tbody tr')].find((r) => r.querySelector('td:nth-child(2)')?.innerText.trim() === 'stamina').querySelector('button[aria-label="필드 수정"]').click(); await __w(600);`,
    pick: `__card('하위 필드 설명')`,
  },
  { name: '2026-11-30-playnanoo', go: '/settings?tab=general&sub=playnanoo', pick: `[[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '플레이나누').parentElement, __card('플레이나누 병행')]` },
  { name: '2026-11-30-withdrawals', go: '/players?tab=withdrawals', pick: `[document.querySelector('[role=tablist]').parentElement, __card('오래 미접속 게스트')]` },
  { name: '2026-11-30-player-delete', go: '/players?account=a4&name=사냥꾼윤', pick: `[[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '삭제').parentElement, __card('계정과 접속 기록')]` },
  { name: '2026-11-30-remote-config-order', go: '/remote-config', pick: `__card('광고 노출 간격')` },
  { name: '2026-11-27-changelog-menu', go: '/', pick: `[...document.querySelectorAll('aside > div')].at(-1)` },
  { name: '2026-11-27-settings-subtabs', go: '/settings?tab=access', pick: `[document.querySelector('[role=tablist]').parentElement, document.querySelector('[aria-pressed]').parentElement]` },
  { name: '2026-11-27-test-players', go: '/settings?tab=access&sub=operators', pick: `__card('게임을 시험하는 플레이어')` },
  {
    name: '2026-11-27-string-default', go: '/player-data-fields',
    setup: `__btn('필드 추가').click(); await __w(600);
      const d = __card('변경 관리에 담기');
      const s = d.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'string'); s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = d.querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'emoticon_loadout'); i.dispatchEvent(new Event('input', { bubbles: true }));
      await __w(400);`,
    pick: `__card('변경 관리에 담기')`,
  },
  { name: '2026-11-27-publish-history', go: '/schema-changes', pick: `__card('게시 이력')` },
  { name: '2026-11-26-settings-tabs', go: '/settings', pick: `document.querySelector('[role=tablist]').parentElement` },
  { name: '2026-11-26-mail-keep', go: '/mails/categories?tab=keep', pick: `[document.querySelector('[role=tablist]').parentElement, document.querySelector('[role=tablist]').parentElement.nextElementSibling]` },
  {
    name: '2026-11-26-purchases-menu', go: '/purchases',
    pick: `[...document.querySelectorAll('aside nav button')].find((b) => b.innerText.includes('결제·보상')).parentElement`,
  },
  { name: '2026-11-25-reset-all', go: '/settings?tab=general&sub=reset', pick: `__card('지워지는 것')` },
  {
    name: '2026-11-25-test-mail', go: '/mails/send',
    // 1단계(발송 방식)를 넘겨야 2단계 발송 대상이 열린다.
    setup: `__btn('다음').click(); await __w(600); __btn('시험 발송').click(); await __w(800);`,
    pick: `__card('시험 우편 받기 권한')`,
  },
  {
    name: '2026-11-25-mail-delete', go: '/mails/records',
    setup: `[...document.querySelectorAll('[role=tab]')].find((t) => t.innerText === '개별 우편').click(); await __w(1500);
      document.querySelector('tbody input[type=checkbox]:not(:disabled)')?.click(); await __w(300);`,
    pick: `__card('우편 삭제')`,
  },
  { name: '2026-11-25-dashboard-refunds', go: '/', pick: `[...document.querySelectorAll('button, a, div')].filter((e) => e.innerText?.startsWith('최근 7일 환불')).sort((a, b) => a.innerText.length - b.innerText.length)[0].parentElement` },
  { name: '2026-11-25-legal-consents', go: '/players?account=a9', pick: `__card('약관 동의')` },
  { name: '2026-11-30-min-version', go: '/settings?tab=access', setup: `__btn('적용 대상').click(); await __w(400);`, pick: `__card('SDK 0.6.0 이상 빌드는')` },
  // 플레이나누 병행을 켠 채 끝나 그 뒤 그림의 버튼이 잠긴다 — 늘 맨 끝에 둔다(가짜 데이터는 다음 실행에서 처음 값으로 돌아간다).
  {
    name: '2026-11-30-playnanoo-web', go: '/settings?tab=general&sub=playnanoo',
    setup: `const sw = document.querySelector('main [role=switch]');
      if (sw.getAttribute('aria-checked') !== 'true') {
        sw.click(); await __w(200);
        __btn('저장').click(); await __w(400);
        [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === '저장').at(-1).click(); await __w(1200);
      }
      await __go('/settings?tab=player&sub=withdrawal');`,
    pick: `__card('웹에서 계정 삭제')`,
  },
]

const only = process.argv[2]
const shots = only ? SHOTS.filter((s) => s.name.startsWith(only)) : SHOTS
if (!shots.length) { console.error(`그런 그림이 없습니다: ${only}`); process.exit(1) }

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-shots-'))
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })

let failed = 0
try {
  let version = null
  for (let i = 0; i < 50 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json() } catch { await new Promise((r) => setTimeout(r, 200)) }
  }
  if (!version) throw new Error('Edge 원격 조종에 붙지 못했습니다.')
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let seq = 0
  const waiting = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id) }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    waiting.set(id, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
  const run = async (code) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }

  // 표가 화면 아래로 잘리지 않게 키를 넉넉히 — 콘솔은 본문 칸 안에서 스크롤해 화면 밖 요소를 못 찍는다.
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1600, deviceScaleFactor: 1, mobile: false })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await send('Page.enable')
  await send('Page.navigate', { url: BASE })
  await new Promise((r) => setTimeout(r, 2500))
  await run(`${HELPERS}
    __btn('가짜 데이터로 들어가기').click(); await __w(1500);
    [...document.querySelectorAll('button')].find((b) => b.innerText.includes('마왕은')).click(); await __w(2000);`)

  fs.mkdirSync(OUT, { recursive: true })
  for (const s of shots) {
    try {
      // 다른 화면을 거쳐 연다 — 같은 주소로 바로 가면 화면이 새로 그려지지 않아 앞 그림에서 연 창과 그 뒤 막이 남는다
      // (2026-11-30 원격 설정 순서 그림이 필드 수정 창의 막에 덮여 어둡게 찍혔다).
      await run(`${HELPERS} await __go('/changelog', 400); await __go(${JSON.stringify(s.go)}); ${s.setup ?? ''}`)
      const rect = await run(`${HELPERS}
        const picked = [${s.pick}].flat().filter(Boolean);
        if (!picked.length) throw new Error('찍을 요소를 못 찾았습니다');
        let why = null;
        for (let i = 0; i < 10; i++) { why = (() => { ${COVER_CHECK} })(); if (!why) break; await __w(500); }
        if (why) throw new Error(why);
        const rs = picked.map((e) => e.getBoundingClientRect());
        const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
        const w = Math.max(...rs.map((r) => r.right)) - x, h = Math.max(...rs.map((r) => r.bottom)) - y;
        return { x, y, w, h };`)
      const pad = 8
      const clip = { x: Math.max(0, rect.x - pad), y: Math.max(0, rect.y - pad), width: rect.w + pad * 2, height: rect.h + pad * 2, scale: 1 }
      const shot = await send('Page.captureScreenshot', { format: 'png', clip })
      const buf = Buffer.from(shot.data, 'base64')
      const file = path.join(OUT, `${s.name}.png`)
      fs.writeFileSync(file, buf)
      const kb = Math.round(buf.length / 1024)
      if (buf.length > MAX_BYTES) { failed++; console.error(`✗ ${s.name}.png ${kb}KB — 200KB 를 넘습니다. 찍는 범위를 줄이세요.`) }
      else console.log(`✓ ${s.name}.png ${Math.round(clip.width)}×${Math.round(clip.height)} ${kb}KB`)
    } catch (e) {
      failed++
      console.error(`✗ ${s.name}: ${e instanceof Error ? e.message : e}`)
    }
  }
  ws.close()
} finally {
  edge.kill()
  setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 1500)
}
console.log(`${shots.length - failed}/${shots.length} 장 찍음`)
if (failed) process.exitCode = 1

// 콘솔·고객센터 웹 화면 꼴 검사(npm run check:ui). 항목마다 막는 것·대신 쓸 것·이유가 아래 RULES 에 있고, 기계가 못 가르는
// 판단(배치·글)은 .claude/rules/console.md 에 있다. 디자인 값(색)은 src/theme.css 한 곳에서만 정한다(U25·U26).
//
// 비슷한 화면이 공용 부품 대신 각자 짠 꼴로 갈라지는 것을 잡는다. 기계가 확실히 가를 수 있는 것만 여기 두고,
// 판단이 필요한 것(설명 문구·이름 표기 등)은 규칙 문장으로 둔다.
//
// 이미 있는 어긋남은 check-ui-baseline.json 에 "규칙|파일" 별 개수로 적어 두고(기준선), 그보다 늘면 실패한다.
// 줄었는데 기준선을 그대로 두어도 실패한다 — 안 줄이면 나중에 같은 만큼 다시 늘어도 못 잡는다.
// 기준선은 --update-baseline 으로 줄일 수만 있다. 정말 예외인 곳은 아래 EXEMPT 에 이유와 함께 적는다.
//
//   node scripts/check-ui.mjs                  검사
//   node scripts/check-ui.mjs --list           남은 어긋남을 규칙별로 전부 나열
//   node scripts/check-ui.mjs --update-baseline 줄어든 개수를 기준선에 반영
//   node scripts/check-ui.mjs --add-rule U25   새로 넣거나 넓힌 규칙의 지금 어긋남을 기준선에 올림
//   node scripts/check-ui.mjs --if-changed     콘솔 화면 파일이 바뀌었을 때만 검사(작업 끝 훅용)
//
// 실패는 종료 코드 2 — 작업 끝 훅이 이 출력을 에이전트에게 돌려줘 고치게 한다.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ADMIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(ADMIN, '..')
const SRC = path.join(ADMIN, 'src')
const BASELINE = path.join(ADMIN, 'scripts', 'check-ui-baseline.json')
const args = new Set(process.argv.slice(2))

const SKIP_DIRS = [path.join(SRC, 'mock')]
// 미리보기 전용 화면(게시 창 등)도 사용자가 읽는 글이라 용어 규칙(terms)만 본다 — 꼴 규칙은 실제 콘솔 화면 몫이다.
// 가짜 데이터(.ts)는 보지 않는다.
const MOCK_DIR = path.join(SRC, 'mock')
const MOCK_SCREENS = fs.readdirSync(MOCK_DIR).filter((f) => f.endsWith('.tsx')).map((f) => path.join(MOCK_DIR, f))
// 고객센터 웹(플레이어가 보는 창)은 용어 규칙(terms)과 디자인 값 규칙(web)만 본다. 꼴 규칙은 콘솔 공용 부품 기준이라 맞지 않는다.
const SUPPORT_SRC = path.join(ADMIN, 'support', 'src')
/** 결과에 보일 경로 — 콘솔은 src/ 기준, 고객센터 웹은 ../support/src 로 잡혀 있어 앞을 떼어 support/src/ 로. */
const shown = (f) => (f.startsWith('../') ? f.slice(3) : `src/${f}`)
// 공용 부품 자신은 꼴 규칙을 검사하지 않는다 — 꼴을 정의하는 곳이다. 화면 글자 규칙만 alsoUi 로 함께 본다.
const UI_DIR = 'components/ui/'

/** 주석을 같은 길이의 공백으로 지운다(위치는 그대로). 주소의 // 는 앞이 글자라 지워지지 않는다. */
function maskComments(t) {
  return t.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '))
}

/** 상대 휘도(0~1). 연한 색 바탕을 가르는 데만 쓴다. */
function luminance(hex) {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

// U18 — 제목을 받는 공용 부품과 그 제목 길이 상한. 규칙 이름에 쓰므로 RULES 보다 먼저 둔다.
const TITLE_TAGS = /<(PageHeader|CardHeader|GroupBox|EditDialog|ConfirmDialog|TableCard)\b/g
const TITLE_MAX = 10

// 각 규칙: find(text) 가 [위치…] 를 돌려준다. bad 는 반드시 걸려야 하고 good 은 걸리면 안 된다(검사기가 살아 있는지
// 매번 확인 — 정규식이 망가져 아무것도 못 잡으면 "깨끗함"과 구분되지 않는다).
const RULES = [
  {
    id: 'U1', name: '큰 탭 줄을 직접 짬', fix: '공용 큰 탭 Tabs 를 쓴다',
    find: (t) => matchAll(t, /border-b-2 -mb-px|-mb-px border-b-2/g),
    bad: "'h-10 px-4 text-sm border-b-2 -mb-px transition-colors'", good: "'border-b border-neutral-200'",
  },
  {
    id: 'U2', name: '화면을 덮는 창을 직접 짬', fix: '되돌리기 어려운 확인은 ConfirmDialog, 값을 넣는 창은 EditDialog 를 쓴다',
    find: (t) => matchAll(t, /fixed inset-0/g),
    bad: '<div className="fixed inset-0 z-50 bg-black/40">', good: '<div className="fixed top-0">',
  },
  {
    id: 'U3', name: '제목 태그를 직접 씀', fix: 'PageHeader(페이지)·CardHeader(카드)·창 부품의 title 을 쓴다',
    find: (t) => matchAll(t, /<h[1-6][\s>]/g),
    bad: '<h3 className="text-base font-semibold">', good: '<CardHeader title="우편" description="…" />',
  },
  {
    id: 'U4', name: '연한 고정색 바탕(어두운 화면에서 안 바뀜)', fix: 'bg-neutral-50·bg-surface·bg-brand-soft 같은 테마 색을 쓴다',
    find: (t) => matchAll(t, /bg-\[#([0-9a-fA-F]{6})\]/g).filter((m) => luminance(m[1]) > 0.6),
    bad: '<div className="bg-[#eef4ff]">', good: '<div className="bg-[#1677ff] text-white">',
  },
  {
    id: 'U5', name: '쪽 넘김 버튼을 직접 짬', fix: '표 바닥 줄 TableFooter 를 쓴다',
    find: (t) => matchAll(t, /w-7 h-7 inline-flex items-center justify-center rounded border border-neutral-200/g),
    bad: 'className="w-7 h-7 inline-flex items-center justify-center rounded border border-neutral-200 disabled:opacity-40"',
    good: 'className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-neutral-100"',
  },
  {
    id: 'U6', name: '파란·흰 테두리 버튼을 직접 짬', fix: '공용 Button(variant primary·edit·outline·dangerOutline)을 쓴다',
    // 아이콘만 있는 작은 버튼·글자 링크·닫기(X)는 공용 Button 꼴이 아니라 대상이 아니다 — 꼴이 Button 과 겹치는 것만 본다.
    // 화면 이동 링크(<Link>·<a>)를 버튼 모양으로 짠 것도 같다 — <button> 만 보던 때 플레이어 상세의 "데이터에서 열기"가 빠져나갔다.
    find: (t) => matchAll(t, /<(button|Link|a)\b/g).filter((m) => {
      const end = t.indexOf(`</${m[1]}>`, m.index)
      const cls = /className=["{`]([^"}`]*)/.exec(t.slice(m.index, end < 0 ? m.index + 600 : end))?.[1] ?? ''
      // 모서리는 rounded·rounded-md 둘 다 — rounded 만 쓴 흰 테두리 버튼(예약 발송 켜기·끄기)이 빠져나갔다.
      return /bg-\[#1677ff\]/.test(cls) || (/(^|\s)rounded(-md)?(\s|$)/.test(cls) && /border-neutral-300/.test(cls))
    }),
    bad: '<button onClick={toggle} className="px-2 py-1 rounded border border-neutral-300 text-xs">끄기</button><Link to="/x" className="h-9 px-3 rounded-md border border-neutral-300 text-sm">열기</Link>',
    good: '<button onClick={close} className="text-neutral-400 hover:text-neutral-700" aria-label="닫기">',
  },
  {
    id: 'U7', name: '입력칸 꼴을 화면마다 정의함', fix: 'components/ui/Input 의 inputCls(입력·고르기 칸)·areaCls(여러 줄)를 가져다 쓴다',
    // 이름이 아니라 내용으로 본다 — fieldCls·inp 처럼 이름을 바꿔 다시 정의한 것이 이름 검사를 빠져나갔다(2026-10-28).
    // 입력칸 테두리 꼴(둥근 모서리 + neutral-300 테두리)을 담은 문자열 상수. 버튼 꼴(hover·inline-flex)은 U6 몫이라 뺀다.
    find: (t) => matchAll(t, /\bconst\s+\w+\s*=\s*(['"`])([^'"`\n]*)\1/g)
      .filter((m) => /\bborder-neutral-300\b/.test(m[2]) && /\brounded/.test(m[2]) && !/hover:|inline-flex/.test(m[2])),
    bad: "const inp = 'w-full h-9 px-3 rounded-md border border-neutral-300 text-sm'",
    good: "const tagCls = 'inline-flex items-center rounded-md border border-neutral-300 hover:bg-neutral-50'",
  },
  {
    id: 'U9', name: '작은 탭을 직접 짬', fix: '카드 안에서 가르면 Segmented, 페이지를 가르면 큰 탭 Tabs 를 쓴다',
    find: (t) => matchAll(t, /inline-flex rounded-lg bg-neutral-100 p-0\.5/g),
    bad: '<div className="inline-flex rounded-lg bg-neutral-100 p-0.5">', good: '<Segmented value={v} onChange={set} options={opts} />',
  },
  {
    id: 'U10', name: '입력칸에 테두리 꼴을 직접 적음', fix: 'inputCls·areaCls·inputCompactCls·dangerInputCls(components/ui/Input) 뒤에 폭만 붙인다',
    // <input>·<select>·<textarea> 의 className 글자에 테두리가 있으면 직접 적은 것이다. 체크박스·라디오·파일은 꼴이 달라 뺀다.
    find: (t) => matchAll(t, /<(input|select|textarea)\b/g).filter((m) => {
      // 이 태그만 본다 — 다음 태그가 시작하거나 스스로 닫히는 데까지(여는 "<" 다음부터 찾아야 자기 자신에서 안 끊긴다)
      const tag = t.slice(m.index + 1, m.index + 700).split(/\/>|<[a-zA-Z]/)[0]
      const cls = /className="([^"]*)"/.exec(tag)?.[1] ?? ''
      return /\bborder\b/.test(cls) && !/type="(checkbox|radio|file|color)"/.test(tag)
    }),
    bad: '<input value={v} className="w-full h-9 px-3 rounded-md border border-neutral-300 text-sm" />',
    good: '<input value={v} className={inputCls + \' w-full\'} />',
  },
  {
    id: 'U11', name: '이름·버튼·선택지에 괄호로 부연함', fix: '괄호를 빼고 단위는 입력칸 옆, 조건은 칸 아래 안내로 옮긴다',
    // 입력칸 이름(label)·표 머리(th)·선택지(option)·버튼의 글자와, 탭·선택지·항목 이름 문자열(label:·name:)을 본다.
    // 글자나 값({…}) 바로 뒤, 또는 한 칸 띄운 뒤의 "(" 만 잡는다 — formatCount(x) 같은 함수 호출은 앞에 공백이 없어 빠진다.
    find: (t) => [
      ...matchAll(t, /<(label|th|option|button|Button)\b[^>]*>([^<]*)<\/\1>/g).filter((m) => ASIDE_PAREN.test(m[2])),
      ...matchAll(t, /\b(label|name): *'([^']*)'/g).filter((m) => ASIDE_PAREN.test(m[2])),
    ],
    bad: '<label className="block text-xs">차단 시간(분)</label>',
    good: '<label className="block text-xs">차단 시간</label>',
  },
  {
    id: 'U12', name: '플레이어 주소를 화면에서 직접 짬', fix: '공용 PlayerLink(표시·상세 이동)·playerPath·withPlayer 를 쓴다',
    find: (t) => matchAll(maskComments(t), /\/players\?|pathname: *['"`]\/players|[?&]account=/g),
    bad: 'navigate(`/purchases?account=${id}`)', good: '// ?account=&name= 으로 넘긴다',
  },
  {
    id: 'U13', name: '표 머리의 시각 이름이 갈라짐', fix: '값이 날짜와 시각이면 "~ 시각"(가입 시각·등록 시각), 상태는 "마지막 ~"',
    find: (t) => matchAll(t, /<th\b[^>]*>[^<]*(일자|한 날|활동시간)[^<]*<\/th>/g),
    bad: '<th className="px-4">등록일자</th>', good: '<th className="px-4">등록 시각</th>',
  },
  {
    id: 'U14', name: '화면 글자에 옛 이름 "유저 데이터"', fix: '콘솔 화면에서는 "플레이어 데이터"로 쓴다(가이드 문서의 SDK 기능 이름은 그대로)',
    alsoUi: true, terms: true,
    // 주석에 쓴 옛 이름은 화면에 안 나오므로 뺀다.
    find: (t) => matchAll(maskComments(t), /유저\s*데이터/g),
    bad: '{/* 안내 */} <p>이 플레이어의 유저데이터</p>', good: '// 유저 데이터 값 수정과 원격 설정이 같다',
  },
  {
    id: 'U15', name: '새로고침 버튼을 직접 짬', fix: '공용 RefreshButton 을 쓴다. 검색 줄이 있으면 그 오른쪽 끝, 없으면 제목 오른쪽(PageHeader 의 actions)',
    // 아이콘과 글자 사이에 다른 부품·닫는 태그가 없는 경우. 다른 버튼의 글자까지 넘어가지 않게 닫는 태그에서 멈춘다.
    find: (t) => matchAll(t, /<RefreshCw\b(?:(?!<\/)[\s\S]){0,200}?새로고침/g),
    bad: '<Button>{busy ? <Loader2 /> : <RefreshCw onClick={() => x()} />}새로고침</Button>', good: '<RefreshCw />구글 환불 확인</Button><RefreshButton />새로고침',
  },
  {
    id: 'U16', name: '카드 제목을 글자만 든 칸으로 직접 짬', fix: 'CardHeader 를 쓴다(설명은 제목만으로 뜻이 분명하지 않을 때만). 표 카드는 TableCard 의 title',
    // 카드의 첫 자식이 굵은 글자(font-medium 등) 칸이면 손으로 짠 제목이다 — 작은 회색 글자라 아래 칸 이름과 안 갈렸다
    // (운영자·아이템·분류 추가). 맨 위 띠(border-b) 안에 굵은 글자를 둔 꼴도 같다(대시보드·통계).
    // 2026-11-10 에 카드 첫 자식 80곳을 나열해 대 보니 이 꼴만 걸리고 본문 칸은 안 걸렸다.
    find: (t) => matchAll(t, /<WhiteCard\b[^>]*>\s*(?:<div\b[^>]*className="[^"]*\bborder-b\b[^"]*"[^>]*>\s*(?:<div\b[^>]*>\s*)?)?<(?:div|p|span)\b[^>]*className="[^"]*\bfont-(?:medium|semibold|bold)\b/g),
    bad: '<WhiteCard>\n  <div className="border-b border-neutral-100 px-5 py-3">\n    <span className="text-sm font-medium text-neutral-800">리텐션</span>',
    good: '<WhiteCard className="p-5">\n  <CardHeader title="분류 추가" description="…" />\n</WhiteCard><WhiteCard><div className="border-b p-5 pb-3">\n<CardHeader title="리텐션" description="…" />',
  },
  {
    id: 'U17', name: '표를 직접 짬', fix: 'TableCard(또는 DataTable)를 쓰고 칸마다 종류(kind)를 정한다 — 폭·정렬·줄바꿈은 종류가 맡는다',
    // 화면마다 칸 폭을 박아 이름이 두 줄로 깨지거나 칸 사이가 벌어졌다(2026-11-10). 공용 부품 안의 <table> 은 UI_DIR 이라 안 본다.
    find: (t) => matchAll(maskComments(t), /<table\b/g),
    bad: '<table className="w-full text-sm">', good: '<TableCard columns={COLUMNS} rows={rows} rowKey={(r) => r.id} />',
  },
  {
    id: 'U18', name: `제목이 ${TITLE_MAX}자를 넘음`, fix: '위에서 이미 보이는 말("이 플레이어의"·"프로젝트"·"새")을 빼고 줄인다. 뜻이 더 필요하면 설명으로',
    // 글자를 그대로 넣은 제목만 본다 — 값·식으로 넣은 제목은 길이를 모른다. 띄어쓰기도 센다(화면에서 차지하는 폭이라서).
    find: (t) => longTitles(maskComments(t)),
    bad: '<TableCard rowKey={(r) => r.id} title="이 플레이어의 최근 변경 이력" /><ConfirmDialog open title={a ? \'취소\' : \'새로 들어온 플레이어에게 그만 보내기\'} />',
    good: '<TableCard rowKey={(r) => r.id} title="변경 이력" actions={<Button title="이 줄을 처음부터 다시 불러오기">새로</Button>} /><PageHeader title={name} />',
  },
  {
    id: 'U19', name: '이름·값 쌍을 글자로 이어 붙임', fix: 'Pairs(이름 옅게·값 진하게·쌍 사이 간격)를 쓴다. 마우스를 올리면 보이는 글처럼 글자만 쓸 곳은 pairsText',
    alsoUi: true,
    // "이름: 값"·"이름=값"을 템플릿 글자로 만드는 곳 — "gold: 이전값 900 · level: 이전값 11"이 한눈에 안 갈렸다(2026-11-10).
    // 시각(`${hh}:${mm}`)은 쌍점 뒤에 띄어쓰기가 없어 안 걸린다. 2026-11-10 저장소 전체에서 걸린 6곳이 전부 이 꼴이었다.
    // JSX 글자로 쓴 {k}: {v} 는 못 잡는다 — 구조 분해 타입({ a }: { a: T })과 글자로 안 갈린다.
    find: (t) => matchAll(maskComments(t), /`[^`\n]*\$\{[^}]+\}(?:: |=)/g),
    bad: 'const s = `${k}: 이전값 ${v}`', good: 'const t = `${pad2(hh)}:${pad2(mm)}`; const u = `${p.label} ${p.value}`',
  },
  {
    id: 'U20', name: '화면 글자에 옛 이름 "세이브 칸"·"숫자 칸"·"필드 형식 다름"·"거두기"나 억지로 순화한 말("판"·"열쇠"·"그림"·"쪽"·"내려받기" 등)', fix: '메뉴 이름과 같은 "데이터 필드"·"숫자 데이터 필드"·"필드 없음"·"형식 다름", 우편은 "취소". 흔히 쓰는 말로 — 판→버전(대전 한 판은 그대로), 열쇠→토큰·키, 그림→이미지, 붙이다·덧붙이다→첨부·추가, 이름표→태그, 쪽→페이지, 내려받기→다운로드, 끌어 놓기→드래그, 꼴→형식, 거르기→필터, 쿠폰 번호→쿠폰 코드, 운영 계정→테스트 플레이어',
    alsoUi: true, terms: true,
    // 같은 것을 화면마다 다른 말로 부르면 운영자가 다른 것으로 읽는다(2026-11-23 사용자 지시 "명칭은 항상 통일"). 주석은 화면에 안 나와 뺀다.
    // "형식 다름"은 지금 이름이라 걸리면 안 된다 — 앞에 "필드"가 붙은 옛 꼴만 잡는다.
    // 우편 거두기는 "취소"로 바꿨다(2026-11-24 사용자 "거둠은 이상해"). 버전 뜻 "판"은 "버전"으로(2026-12-01 사용자 "억지로 한글을
    // 쓰면 오히려 어색하다") — "판"은 대전 한 판 뜻으로도 쓰여 통째로 막을 수 없어, 버전 뜻에만 붙는 앞뒤 말
    // ("새·옛·지난·이전·최소·최신·올린·SDK 판", "판 번호·정보·확인·이름표", "판을 올", 번호 뒤 "판")로 가른다.
    // 같은 날 나머지 순화어도 흔히 쓰는 말로 바꿨다(사용자 "전부 바꾸기"). 붙여 넣기(paste)는 흔한 말이라 두고, 첨부 뜻
    // ("붙일"·"붙여 주세요")만 잡는다. "쪽"은 오른쪽·이쪽 같은 방향 뜻이 많아 페이지 뜻 꼴(이전·다음 쪽, 쪽을 넘김, 쪽 번호,
    // "이 쪽 전체")만 잡는다. 콘솔 화면·미리보기 화면·고객센터 웹(한국어 글)에 함께 건다.
    find: (t) => matchAll(maskComments(t), /세이브\s*칸|숫자\s*칸|칸\s*없음|숫자\s*아님|필드\s*형식\s*다름|거두|거둔|거둠|거둘|거둬|(?:새|옛|지난|이전|최소|최신|올린|SDK)\s*판(?![매단정별])|판\s*(?:번호|정보|확인|이름표)|판을\s*올|(?:\d|\})판|열쇠|그림(?!자)|이름표|덧붙|붙일|붙여\s*주|(?:이전|다음)\s*쪽|이\s+쪽\s+전체|쪽을\s*넘|쪽\s*번호|내려받|끌어\s*(?:서|놓)|줄을\s*끌|(?<!글)꼴(?!찌)|거르기|쿠폰\s*번호|(?<!「)운영\s*계정(?!」)/g),
    bad: '<span>운영 계정 값</span><span>세이브 칸을 불러오지 못했습니다.</span><StatusText tone="bad">숫자 아님</StatusText><StatusText tone="bad">필드 형식 다름</StatusText><Tag>거둠</Tag><b>지난 판</b>{`${v}판`}<b>새 판이 퍼지는 중</b><span>SDK 판</span><span>판 번호</span><span>판을 올려야</span><span>관리 열쇠</span><span>그림 첨부</span><span>덧붙일 내용</span><button aria-label="다음 쪽" /><span>CSV 내려받기</span><span title="끌어서 순서 바꾸기" /><span>쿠폰 번호</span>',
    good: '// 세이브 칸 목록 — 숫자 칸만, 필드 형식 다름, 거둔 우편, 새 판, 관리 열쇠, 그림, 끌어서\n<span>데이터 필드를 불러오지 못했습니다.</span><StatusText tone="bad">형식 다름</StatusText><span>필드 없음·형식 다름 2개</span><Tag>취소</Tag><b>지난 버전</b><span>모든 판이 무효</span><span>상대 신고를 기다리는 판</span><span>전체 판 수</span><span>SDK 버전을 올려야</span><span>새 판매 상품</span><span>관리 토큰</span><span>이미지 첨부</span><span>여기 붙여 넣습니다</span><span>오른쪽 끝</span><span>이쪽으로</span><button aria-label="다음 페이지" /><span>CSV 다운로드</span><span>그림자</span><span>쿠폰 코드</span><span>글꼴</span><span>「운영 계정」 이름이 「테스트 플레이어」로</span><span>운영자 계정</span>',
  },
  {
    id: 'U21', name: '글자 크기가 네 단계(24·16·14·12px) 밖', fix: 'text-2xl(페이지 제목·큰 숫자)·text-base(카드 제목)·text-sm(본문)·text-xs(칸 이름·보조)로 맞춘다',
    alsoUi: true,
    // 화면마다 11·13·18·20px 이 섞여 같은 역할의 글자 크기가 갈렸다(2026-11-23). 고정폭 글꼴은 같은 크기에서 커 보여
    // 13px 이 본문 14px 과 맞는다 — 같은 글자열에 font-mono 가 있으면 13px 만 통과시킨다. 메뉴 숫자 표시는 CountBadge(EXEMPT).
    find: (t) => matchAll(maskComments(t), /(?<![-\w])text-(\[\d+(?:\.\d+)?(?:px|rem)\]|lg|xl|[3-9]xl)(?![-\w])/g)
      .filter((m) => !(m[1] === '[13px]' && /\bfont-mono\b/.test(stringAround(t, m.index)))),
    bad: '<span className="text-[11px] text-neutral-400"><h1 className="text-xl font-semibold"><b className="text-[13px]">',
    good: '<span className="text-xs text-neutral-400"><h2 className="text-2xl"><code className="font-mono text-[13px]"><i className="text-[color:var(--x)] text-[#1677ff]">',
  },
  {
    id: 'U22', name: '카드에 max-w 를 달아 좁힘', fix: '카드는 탭줄과 같은 전체 폭으로 두고, 읽기 좋은 폭은 안쪽 내용에만(FormCard 처럼) 단다',
    // 카드마다 폭이 달라 탭줄보다 짧은 카드가 화면을 좁아 보이게 했다(2026-11-25 사용자 지적). 안쪽 자식에 거는
    // `[&>*]:max-w-*` 꼴은 카드 폭이 아니라 내용 폭이라 통과시킨다. 페이지 맨 바깥 div 의 max-w 는 카드 안쪽 div 와
    // 글자로 안 갈려 여기서 못 본다 — console.md 「폭」이 맡는다.
    find: (t) => matchAll(maskComments(t), /<(?:WhiteCard|TableCard|FormCard|GroupBox|CardStack)\b[^>]*?(?<![:\w-])max-w-(?!full\b|none\b)/g),
    bad: '<WhiteCard className="p-5 space-y-5 max-w-2xl"><FormCard className="max-w-3xl">',
    good: '<WhiteCard className="p-5 space-y-5 [&>*:not(:first-child)]:max-w-2xl"><WhiteCard className="max-w-full"><div className="max-w-2xl">',
  },
  {
    id: 'U23', name: '버튼 글에 "고른·선택한" 같은 수식어', fix: '버튼은 대상 + 동사로 짧게("우편 삭제") — 고른 것은 화면의 고르기 칸이 보여 준다',
    // 2026-11-25 「N통 고름」「고른 우편 지우기」를 사용자가 "최대한 간결하게"로 고치게 했다. 버튼(글자·title)과 확인 단추 글만 본다 —
    // 빈 목록·설명 글의 "선택한"은 문장이라 여기서 막지 않는다. 글자 길이는 정상 이름까지 걸려 검사하지 않는다(console.md 「버튼」).
    find: (t) => {
      const m = maskComments(t)
      return [
        ...matchAll(m, /<Button\b(?:(?!<\/Button>)[\s\S]){0,800}?<\/Button>/g).filter((x) => PICK_WORDS.test(x[0])),
        ...matchAll(m, /confirmLabel=\{?[^\n]*/g).filter((x) => PICK_WORDS.test(x[0])),
      ]
    },
    bad: '<Button onClick={() => del()}>고른 우편 지우기</Button><ConfirmDialog confirmLabel="선택한 항목 삭제" />',
    good: '// 고른 우편 지우기\n<Button onClick={() => del()}><Trash2 />우편 삭제</Button><span>{n}통</span><DataTable emptyText="선택한 리더보드가 없습니다." /><ConfirmDialog confirmLabel="삭제" />',
  },
  {
    id: 'U24', name: '값·항목을 가운뎃점으로 이음', fix: '같은 종류 나열은 Tag 를 간격 두고 나란히, 주 내용 + 덧붙임은 둘째 줄 작은 회색 글씨, 이름과 값은 Pairs 로 가른다(console.md 「값이 여럿 든 칸」)',
    alsoUi: true,
    // 2026-11-26 사용자 지시 "점으로 나누지 말 것". 띄어 쓴 " · " 만 본다 — 붙여 쓴 "점검·버전" 은 두 낱말을 묶은 이름이라
    // 앞뒤가 글자여서 안 걸린다. 같은 날 저장소 전체에서 띄어 쓴 80곳이 전부 값·항목을 가르는 데 쓰였고 붙여 쓴 111곳은 하나도 안 걸렸다.
    find: (t) => matchAll(maskComments(t), /(?<=^|[\s'"`>{])·(?=\s)/gm),
    bad: "<span>{a} · {b}</span>{i > 0 && ' · '}{items.join(' · ')}<span>· 마스터</span>",
    good: '// 금액 · 인원\n<Button>점검·버전 열기</Button><p>영문·숫자·밑줄만</p>',
  },
  {
    id: 'U25', name: '색을 직접 적음(#색·rgb(…))', fix: '테마 색 클래스(text-brand·bg-surface·text-chart-1 등)를 쓴다. 코드에서 쓸 색(그래프·style)은 src/theme.ts 의 BRAND·chartColor·themeColor. 새 색이 필요하면 src/theme.css 에 변수로 더한다',
    alsoUi: true, web: true,
    // 디자인 값은 src/theme.css 한 곳에서만 정한다(2026-12-02 사용자 승인 — 규칙집 대신 공용 부품 + 검사). 클래스 임의값(text-[#1677ff])과
    // 코드 글자('#f59e0b'·rgba(22, 119, 255, …)) 둘 다 본다. var(--…) 를 쓴 것은 테마 값이라 통과한다.
    // 프로젝트 색은 화면 꼴이 아니라 운영자가 고르는 데이터라 뺀다 — 고르기 선택지(hex: '…')와 기본 색(EXEMPT 의 projectTarget).
    // 2026-12-02 첫 실행 142곳 중 오탐 20곳(프로젝트 색 14·가짜 데이터 2·이미지 바탕 1·계산값 style 3)을 이렇게 걷어냈다.
    find: (t) => matchAll(maskComments(t), /(?<![\w&#/$-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?)\(\s*\d/g)
      .filter((m) => !/\bhex:\s*['"]$/.test(t.slice(Math.max(0, m.index - 12), m.index))),
    bad: '<b className="text-[#1677ff] hover:bg-[#1677ff]/90" /><path fill="#f59e0b" />{ background: `rgba(22, 119, 255, ${a})` }',
    good: '// 예전 #1677ff\n<b className="text-brand bg-[color:var(--accent)]" /><a href="#faq" /><i style={{ color: themeColor(\'brand\', 0.5) }} />{`#${n}`}<p>&#8203;</p><b>rgb(var(--brand))</b>{ name: \'보라\', hex: \'#7c3aed\' }',
  },
  {
    id: 'U26', name: '여백·모서리·테두리·줄 간격을 임의값으로 적음', fix: 'Tailwind 기본 단계(p-4·gap-2·rounded-md·border·leading-5)를 쓴다. 고객센터 웹 글자 크기는 text-body·text-tiny(support/tailwind.config.js). 정말 새 값이 필요하면 tailwind 설정에 이름을 붙여 더한다',
    alsoUi: true, web: true,
    // 화면마다 [13px]·[18px] 를 적으면 같은 역할의 여백이 갈린다. 폭·높이(w-[…]·max-w-[…])는 칸마다 실제로 달라 보지 않는다.
    // 안전 영역(env(safe-area-…))은 기기가 정하는 값이라 통과. 콘솔 글자 크기는 U21 이 따로 보므로 text-[…] 는 고객센터 웹에서만 본다.
    // 인라인 style 의 여백·글자 값도 같다 — 들여쓰기처럼 계산하는 값은 기준선에 남는다.
    find: (t, rel = '') => [
      ...matchAll(maskComments(t), /(?<![\w-])(?:[a-z-]+:)*-?(p[xytblrse]?|m[xytblrse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|rounded(?:-[a-z]{1,2})?|border(?:-[trblxy])?|leading|tracking|text)-\[([^\]\s]+)\]/g)
        .filter((m) => !/^(#|color:|rgb|hsl|var\()/.test(m[2]) && !/env\(safe-area/.test(m[2]))
        .filter((m) => m[1] !== 'text' || rel.startsWith('../')),
      // 숫자를 그대로 적은 것만 — 깊이만큼 들여쓰기·아이콘 크기에 맞춘 글자처럼 계산하는 값은 클래스로 못 쓴다.
      ...matchAll(maskComments(t), /style=\{\{[^}]*?\b(padding\w*|margin\w*|gap|rowGap|columnGap|borderRadius|borderWidth|fontSize|lineHeight|letterSpacing)\s*:\s*['"`]?-?\d/g),
    ],
    bad: '<b className="p-[13px] sm:-mt-[2px] rounded-[10px] border-[3px] leading-[18px]" /><i style={{ paddingLeft: 12 }} /><i style={{ margin: \'4px 0\' }} />',
    good: '<b className="p-3 -mt-0.5 rounded-lg border-2 leading-5 w-[120px] min-w-[18px] text-[#1677ff] border-[color:var(--accent)] right-[calc(0.5rem+env(safe-area-inset-right,0px))] text-[13px]" /><i style={{ width: 4, paddingLeft: depth * 16, fontSize: Math.round(size * 0.4) }} />',
  },
  {
    id: 'U27', name: '아이콘 하나짜리 버튼을 직접 짬', fix: 'IconButton(icon·label·tone neutral·danger·ok, 빈자리는 IconButtonGap)을 쓴다. 태그 안의 빼기 X 는 Tag 의 onRemove',
    // 표 줄 끝 연필·휴지통이 화면마다 w-7·p-1·p-1.5 와 회색 단계를 따로 적어 크기·색이 갈렸다(2026-12-02, 35곳).
    // 첫 실행 56곳 중 오탐 5곳 — 메뉴 틀 3곳(EXEMPT)과 태그 안 X 2곳(Tag onRemove 를 만들어 고칠 곳이 생겼다).
    // 글자 없이 아이콘만 든 <button> 을 본다 — {busy ? <Loader2/> : <Check/>} 처럼 아이콘만 고르는 식도 아이콘으로 친다.
    find: (t) => buttons(maskComments(t)).filter((b) => /<[A-Z]\w*\b/.test(b.inner) && visibleText(b.inner) === ''),
    bad: '<button onClick={del} className="w-7 h-7 rounded hover:bg-red-50" aria-label="삭제"><Trash2 className="w-3.5 h-3.5" /></button><button onClick={() => save(k)} className="text-emerald-600">{busy ? <Loader2 className="w-4 h-4" /> : <Check className="w-4 h-4" />}</button>',
    good: '<IconButton icon={Trash2} label="삭제" tone="danger" /><button onClick={() => go()}><Plus className="w-3 h-3" />추가</button><button>{label}</button><button><ChevronDown />{t(lang, \'more\')}</button>',
  },
  {
    id: 'U28', name: '파란 글자 버튼을 직접 짬', fix: 'Button variant="link"(size sm 이면 12px)를 쓴다',
    // "추가"·"적용 대상"처럼 글 흐름에 놓인 파란 글자 버튼이 12곳에서 각자 짜여 있었다(2026-12-02).
    find: (t) => buttons(maskComments(t)).filter((b) => /(?<![:\w-])text-(?:brand|\[#1677ff\])(?![\w/-])/.test(b.cls) && !/\b(?:bg|border)-/.test(b.cls)),
    bad: '<button onClick={add} className="inline-flex items-center gap-1 text-xs text-[#1677ff]"><Plus />추가</button>',
    good: '<Button variant="link" size="sm" onClick={add}><Plus />추가</Button><button className="text-neutral-400 hover:text-brand"><Pencil /></button><button className="bg-brand text-white">저장</button>',
  },
  {
    id: 'U29', name: '고객센터 웹에서 카드·버튼·입력칸을 직접 짬', fix: 'support/src/ui.tsx 의 Card·CardButton·AccentButton·OutlineButton·inputCls·areaCls 를 쓴다',
    web: true,
    // 고객센터 웹 화면(App.tsx)이 흰 카드·흰 버튼·입력칸을 줄마다 클래스로 짜 모서리·여백이 갈렸다(2026-12-02 — 카드 9곳·버튼 2곳).
    // 웹 파일에서만 본다 — 콘솔 화면의 같은 꼴은 U6·U10·U16 몫이다.
    find: (t, rel = '') => (rel.startsWith('../') || !rel ? matchAll(maskComments(t), /className=["{`][^"}`]*?\brounded(?:-lg|-md)?\b[^"}`]*?\bborder-neutral-[23]00\b[^"}`]*?\bbg-white\b|className=["{`][^"}`]*?\bbg-white\b[^"}`]*?\brounded(?:-lg|-md)?\b[^"}`]*?\bborder-neutral-[23]00\b|className=["{`][^"}`]*?\bborder-neutral-[23]00\b[^"}`]*?\bbg-white\b[^"}`]*?\brounded/g) : []),
    bad: '<div className="rounded-lg border border-neutral-200 bg-white px-4 py-4"><button className="h-11 rounded border border-neutral-300 bg-white text-sm">',
    good: '<Card className="px-4 py-4"><OutlineButton>취소</OutlineButton><div className="rounded-lg bg-white"><div className="border-b border-neutral-200 bg-white">',
  },
  {
    id: 'U30', name: '입력칸 이름 묶음 부품을 화면에서 따로 정의함', fix: 'FormField(label·hint·error)를 쓴다. 검색 줄 안이면 FilterField',
    // 칸 이름 + 입력 + 안내를 묶는 Field 를 네 화면이 따로 정의해 이름 크기·굵기가 갈렸다(2026-12-04). 화면 파일 안에서
    // {children} 을 받으면서 칸 이름 꼴(<label> 이나 12px 회색 글자)을 그리는 부품 정의를 잡는다.
    find: (t) => componentDefs(maskComments(t)).filter((d) =>
      /\{children\}/.test(d.body) && (/<label\b/.test(d.body) || /className=["{`][^"}`]*\btext-xs\b[^"}`]*\btext-neutral-[45]00\b/.test(d.body))),
    bad: 'function Field({ label, children }: P) {\n  return <div><label className="block text-xs text-neutral-500">{label}</label>{children}</div>\n}\n',
    good: 'function Step({ title, children }: P) {\n  return <WhiteCard><CardHeader title={title} />{children}</WhiteCard>\n}\nfunction Note({ text }: P) {\n  return <p className="text-xs text-neutral-500">{text}</p>\n}\n',
  },
  {
    id: 'U31', name: '브라우저 기본 고르기 칸(<select>·<datalist>)을 직접 씀', fix: 'Select(하나 고르기)·MultiSelect(여러 개 고르기, 검색·태그) — components/ui/Select. 고객센터 웹은 support/src/ui.tsx 의 Select',
    web: true,
    // 펼친 목록이 브라우저·휴대폰 기본 창이라 화면마다·기기마다 모양이 달랐다 — 직접 그리는 공용 부품으로 옮겼다(2026-12-09, 42곳).
    find: (t) => matchAll(maskComments(t), /<(?:select|datalist)\b/g),
    bad: '<select value={v} onChange={(e) => setV(e.target.value)} className={inputCls}><option value="a">A</option></select><datalist id="f" />',
    good: '<Select value={v} onChange={setV}><option value="a">A</option></Select><MultiSelect values={vs} onChange={setVs} options={opts} />',
  },
  {
    id: 'U32', name: '쪽 넘김 표의 정렬을 화면에서만 함', fix: '서버 정렬로 넘긴다 — 표에 sort={{ value, onChange }} 를 달고 목록 요청에 order·sortKey 를 실어 보낸다. 최근 몇 건만 받는 목록이면 sortValue 를 뺀다',
    // 서버가 쪽을 나눠 주는 표에 sortValue 만 달면 지금 쪽 안에서만 줄이 바뀌어 「가장 이른 것」이 거짓이 된다(2026-12-10 리뷰).
    // 같은 파일에 정렬 값이 있고, 쪽 넘김(TableFooter)이 정렬을 밖으로 넘기는 sort={{ 보다 많으면 잡는다 —
    // 표 둘 중 하나만 서버 정렬을 단 파일(채팅 메시지·차단 목록 꼴)도 걸리게 개수로 본다.
    find: (t) => {
      const m = maskComments(t)
      const footers = matchAll(m, /<TableFooter\b/g).length
      const sorts = matchAll(m, /\bsort=\{\{/g).length
      return footers > sorts ? matchAll(m, /\bsortValue\s*:/g) : []
    },
    bad: "const cols = [{ key: 'at', kind: 'datetime', sortValue: (r) => r.at, cell: (r) => r.at }]\n<TableCard columns={cols} sort={{ value: a, onChange: setA }} footer={<TableFooter page={page} />} />\n<TableCard columns={cols} footer={<TableFooter page={page2} />} />",
    good: "const cols = [{ key: 'at', kind: 'datetime', sortValue: (r) => r.at, cell: (r) => r.at }]\n<TableCard columns={cols} sort={{ value: sort, onChange: setSort }} footer={<TableFooter page={page} />} />",
  },
  {
    id: 'U33', name: '연필(바꾸기) 버튼이 수정 꼴이 아님', fix: '바꾸기 버튼은 Button variant="edit"(옅은 주 색). 보조 동작이면 연필 아이콘을 빼거나 다른 아이콘을 쓴다',
    // 바꾸기는 옅은 주 색, 보조(취소·새로고침)는 흰·회색으로 갈랐다(2026-12-11 사용자 결정) — 연필이 든 버튼은 edit 여야 한다.
    find: (t) => {
      const m = maskComments(t)
      const out = []
      for (const b of m.matchAll(/<Button\b/g)) {
        const end = jsxTagEnd(m, b.index + b[0].length)
        if (end < 0) continue
        const attrs = m.slice(b.index, end)
        if (attrs.trimEnd().endsWith('/')) continue
        const close = m.indexOf('</Button>', end)
        if (close < 0 || !/<(Pencil|PenLine)\b/.test(m.slice(end, close))) continue
        if (!/variant=(?:"edit"|\{[^}]*'edit'[^}]*\})/.test(attrs)) out.push(b)
      }
      return out
    },
    bad: '<Button size="sm" onClick={open}><Pencil className="w-3.5 h-3.5" /> 수정</Button>',
    good: '<Button variant="edit" size="sm" onClick={() => open()}><Pencil className="w-3.5 h-3.5" /> 수정</Button>\n<Button variant={has ? \'edit\' : \'primary\'}>{has ? <Pencil /> : <Plus />}</Button>\n<Button onClick={() => cancel()}>취소</Button>',
  },
  {
    id: 'U8', name: '브라우저 기본 알림·확인 창', fix: 'ConfirmDialog·ErrorBanner 를 쓴다',
    find: (t) => matchAll(t, /\bwindow\.(alert|confirm|prompt)\s*\(|(?<![.\w])alert\s*\(/g),
    bad: "if (window.confirm('지울까요?')) remove()", good: '<ConfirmDialog open={asking} title="지울까요?" />',
  },
]

// 정말 예외인 곳. 이유를 적지 않은 예외는 두지 않는다.
const EXEMPT = {
  // 로그인 전 화면은 콘솔 틀(메뉴·머리) 밖의 전체 화면이라 자체 배치를 쓴다.
  U3: ['pages/Login.tsx', 'pages/ProjectSelect.tsx'],
  // 좁은 화면에서 연 메뉴 뒤의 어두운 바닥 — 값을 넣거나 확인받는 창이 아니라 누르면 메뉴가 닫히는 바닥이다.
  U2: ['components/Layout.tsx'],
  // 스위치 손잡이는 켜짐(파랑)·꺼짐(회색) 바탕 위에 늘 흰색이어야 보인다 — 테마 색을 쓰면 어두운 화면에서 바탕과 섞인다.
  U4: ['components/ui/Switch.tsx'],
  // 공용 새로고침 버튼 자신.
  U15: ['components/ui/FilterBar.tsx'],
  // 18px 원 안에 "99+"까지 들어가야 하는 메뉴 숫자 표시 — 11px 가 아니면 원을 넘친다.
  U21: ['components/ui/CountBadge.tsx'],
  // 로그인 전 화면·AI 연결 동의 화면의 가운데 상자 — 탭줄이 없는 전체 화면이라 맞출 폭이 없다.
  U22: ['pages/Login.tsx', 'pages/OAuthAuthorize.tsx'],
  // 메뉴 틀(사이드바·머리 띠)의 접기·펴기 버튼 — 사이드바 색 변수와 색 띠 위 흰 테두리를 쓰는 틀 전용 꼴이다.
  U27: ['components/Layout.tsx'],
  // 고객센터 웹 공용 부품 파일 — 꼴을 정의하는 곳이다.
  U29: ['../support/src/ui.tsx'],
  // 프로젝트 기본 색은 운영자가 바꾸는 데이터의 처음 값이다. 고객센터 웹 가짜 데이터는 배포되지 않고, 첨부 이미지 바탕의 흰색은
  // 투명 부분을 JPEG 로 바꿀 때 채우는 값이라 화면 모드와 무관하다.
  // theme.css 는 색 값을 정하는 단 한 곳이다.
  U25: ['theme.css', 'lib/projectTarget.ts', 'lib/projectList.ts', '../support/src/mock.ts', '../support/src/image.ts'],
}

// U23 — 버튼 글에 붙는 고르기 수식어.
const PICK_WORDS = /고른|선택한|선택된|선택됨|고름/

// U11 — 한글 뒤(붙거나 한 칸) · 영문/숫자/마침표 뒤 한 칸 · 값({…}) 뒤 한 칸의 여는 괄호.
const ASIDE_PAREN = /[가-힣]\s?\(|[A-Za-z0-9.%] \(|\} \(/

/**
 * 부품의 여는 태그에서 바깥 층(중괄호 밖)의 title="…"·title={'…'} 를 찾아 상한을 넘는 것만 돌려준다.
 * 중괄호 안의 > (화살표 함수·actions 에 든 버튼)에서 태그가 끝난 것으로 보지 않게 깊이를 센다 — 안쪽 버튼의 title(툴팁)도 빼야 한다.
 */
function longTitles(t) {
  const out = []
  for (const m of t.matchAll(TITLE_TAGS)) {
    const from = m.index + m[0].length
    let depth = 0, quote = null, end = t.length
    const outer = [] // 바깥 층 글자의 위치
    for (let i = from; i < t.length; i++) {
      const c = t[i]
      if (quote) { if (c === quote) quote = null; if (depth === 0) outer.push(i); continue }
      if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) { end = i; break }
      if (depth === 0 || (depth === 1 && c === '{')) outer.push(i)
    }
    const attrs = t.slice(from, end)
    // title={조건 ? '…' : '…'} 처럼 식 안에 글자를 넣은 것도 글자마다 잰다 — 변수만 든 식은 글자가 없어 안 걸린다.
    for (const a of attrs.matchAll(/\btitle=(?:"([^"]*)"|\{([^{}]*)\})/g)) {
      if (!outer.includes(from + a.index)) continue
      const texts = a[1] !== undefined ? [a[1]] : [...a[2].matchAll(/(['"])([^'"]*)\1/g)].map((q) => q[2])
      const long = texts.find((text) => [...text].length > TITLE_MAX)
      if (long !== undefined) out.push({ index: from + a.index, 1: long })
    }
  }
  return out
}

/** from 에서 시작한 여는 태그가 끝나는 '>' 위치 — 속성 안의 {…}(화살표 함수 =>)와 따옴표 안의 > 는 건너뛴다. */
function tagEnd(t, from) {
  let depth = 0, quote = null
  for (let i = from; i < t.length; i++) {
    const c = t[i]
    if (quote) { if (c === quote) quote = null; continue }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return t.length
}

/** 맨 바깥의 부품 정의(function Name( · const Name = () 마다 { index, body } — body 는 다음 맨 바깥 정의 앞까지. */
function componentDefs(t) {
  const starts = matchAll(t, /^(?:export\s+)?(?:default\s+)?(?:function\s+([A-Z]\w*)\s*[(<]|const\s+([A-Z]\w*)\s*=\s*\()/gm)
  return starts.map((m, i) => ({ index: m.index, body: t.slice(m.index, starts[i + 1]?.index ?? t.length) }))
}

/** <button …>…</button> 마다 { index, cls(여는 태그의 className 글자), inner(안쪽) }. */
function buttons(t) {
  return matchAll(t, /<button\b/g).map((m) => {
    const open = tagEnd(t, m.index + 1)
    const close = t.indexOf('</button>', open)
    const head = t.slice(m.index, open)
    return { index: m.index, cls: /className=["{`]([^"}`]*)/.exec(head)?.[1] ?? '', inner: t.slice(open + 1, close < 0 ? open + 1 : close) }
  })
}

/**
 * JSX 안쪽에서 화면에 글자로 나오는 것만 남긴다. 태그는 지우고, {…} 식은 안에 태그가 든 것(아이콘을 고르는 식)만 지운다 —
 * {label}·{t(lang, 'x')} 처럼 글자를 내는 식은 남겨 글자 버튼으로 본다.
 */
function visibleText(inner) {
  let out = ''
  for (let i = 0; i < inner.length;) {
    const c = inner[i]
    if (c === '<') { i = tagEnd(inner, i + 1) + 1; continue }
    if (c === '{') {
      let depth = 0, j = i
      for (; j < inner.length; j++) { if (inner[j] === '{') depth++; else if (inner[j] === '}' && --depth === 0) break }
      const block = inner.slice(i, j + 1)
      if (!block.includes('<')) out += block
      i = j + 1
      continue
    }
    out += c
    i++
  }
  return out.trim()
}

/** index 를 감싼 따옴표 글자열(클래스 목록) — 앞뒤로 가장 가까운 따옴표·백틱까지. */
function stringAround(t, index) {
  const before = Math.max(t.lastIndexOf('"', index), t.lastIndexOf("'", index), t.lastIndexOf('`', index))
  const ends = ['"', "'", '`'].map((q) => t.indexOf(q, index)).filter((i) => i >= 0)
  return t.slice(before + 1, ends.length ? Math.min(...ends) : t.length)
}

/** JSX 여는 태그의 끝 '>' 위치 — 중괄호·따옴표 안의 '>'(화살표 함수 등)는 건너뛴다. 못 찾으면 -1. */
function jsxTagEnd(t, i) {
  let depth = 0, q = null
  for (; i < t.length; i++) {
    const c = t[i]
    if (q) { if (c === q && t[i - 1] !== '\\') q = null; continue }
    if (c === '"' || c === "'" || c === '`') { q = c; continue }
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return -1
}

function matchAll(text, re) {
  return [...text.matchAll(re)]
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.includes(p)) walk(p, out) }
    else if (p.endsWith('.tsx') || p.endsWith('.ts') || p.endsWith('.css')) out.push(p)
  }
  return out
}

function changedSinceCommit() {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' })
    return out.split('\n').some((l) => {
      const p = l.slice(3).trim().replace(/^"|"$/g, '')
      return p.startsWith('Admin~/src/') || p.startsWith('Admin~/support/src/') || p.startsWith('Admin~/scripts/check-ui') || p.startsWith('Admin~/supabase/functions/admin-api/')
        || p === 'Samples~/DatabaseSetup/SQL/player/install.sql'
    })
  } catch { return true } // git 을 못 부르면 판정을 포기하고 검사한다
}

function fail(lines) {
  process.stderr.write(lines.join('\n') + '\n')
  process.exit(2)
}

// 검사기가 도중에 죽어도 실패(2)로 알린다. 작업 끝 훅은 .claude/hooks/stop-check.mjs 가 감싸 0 이 아닌 종료를
// 전부 실패로 보므로 문법·불러오기 오류(1)도 막힌다 — 단 같은 응답을 다시 쓰는 중이거나 커밋 안 된 변경이 모두
// 다른 세션 것이면 막지 않고 알리기만 한다.
process.on('uncaughtException', (e) => fail([`[check-ui] 검사기가 도중에 멈췄다: ${e?.stack ?? e}`]))

if (args.has('--if-changed') && !changedSinceCommit()) process.exit(0)

// 검사기 자체 점검 — 규칙 하나라도 제 예시를 못 가르면 결과를 믿을 수 없다.
const broken = RULES.filter((r) => r.find(r.bad).length === 0 || r.find(r.good).length > 0).map((r) => r.id)
if (broken.length) fail([`[check-ui] 검사기 고장 — ${broken.join(', ')} 규칙이 제 예시를 못 가른다. scripts/check-ui.mjs 를 고친다.`])

// 화면과 콘솔 서버에 복제한 글자 — 서버(Deno)는 화면 코드를 가져다 쓸 수 없어 두 곳에 둔다. 어긋나면 이름을
// 정하지 않은 프로젝트의 전체 초기화가 늘 「이름이 맞지 않음」으로 막힌다. 어느 쪽이든 못 찾으면 실패다.
const SHARED_TEXT = [
  { name: 'UNNAMED_PROJECT', files: ['src/lib/unnamedProject.ts', 'supabase/functions/admin-api/index.ts'] },
]
for (const s of SHARED_TEXT) {
  const re = new RegExp(`\\b${s.name}\\s*=\\s*(['"])(.*?)\\1`)
  const found = s.files.map((f) => {
    const p = path.join(ADMIN, f)
    return fs.existsSync(p) ? re.exec(fs.readFileSync(p, 'utf8'))?.[2] : undefined
  })
  if (found.some((v) => v === undefined)) fail([`[check-ui] ${s.name} 를 못 찾았다 — ${s.files.filter((_, i) => found[i] === undefined).join(', ')}`])
  if (new Set(found).size > 1) fail([`[check-ui] ${s.name} 글자가 다르다 — ${s.files.map((f, i) => `${f} 「${found[i]}」`).join(' · ')}`])
}

// 필드 설명 글자 수 한도 — 화면·가짜 데이터(src/lib/fieldDescription.ts)와 서버(install.sql)의 같은 값. 어긋나면 화면이 받은 설명을
// 서버가 거절하거나 그 반대가 된다. 함수가 여러 번 정의돼 있으면 마지막 정의(설치 뒤 남는 것)를 본다. 못 찾으면 실패다.
const INSTALL_SQL = path.join(REPO, 'Samples~', 'DatabaseSetup', 'SQL', 'player', 'install.sql')
const LIMIT_SRC = path.join(ADMIN, 'src', 'lib', 'fieldDescription.ts')
const SQL_LIMITS = [
  { name: 'DATA_FIELD_DESCRIPTION_MAX', fn: 'ts_admin_user_data_set_description', re: /char_length\(\s*v_desc\s*\)\s*>\s*(\d+)/ },
  { name: 'DATA_FIELD_DESCRIPTION_MAX', fn: 'ts_admin_schema_stage', re: /char_length\(\s*v_desc\s*\)\s*>\s*(\d+)/ },
  { name: 'REMOTE_FIELD_DESCRIPTION_MAX', fn: 'ts_admin_remote_config_set_field_meta', re: /char_length\(\s*coalesce\(\s*e->>'description'\s*,\s*''\s*\)\s*\)\s*>\s*(\d+)/ },
]
{
  if (!fs.existsSync(INSTALL_SQL) || !fs.existsSync(LIMIT_SRC)) fail([`[check-ui] 설명 한도 대조 — ${!fs.existsSync(INSTALL_SQL) ? INSTALL_SQL : LIMIT_SRC} 가 없다`])
  const sql = fs.readFileSync(INSTALL_SQL, 'utf8')
  const src = fs.readFileSync(LIMIT_SRC, 'utf8')
  for (const l of SQL_LIMITS) {
    const screen = new RegExp(`export const ${l.name}\\s*=\\s*(\\d+)`).exec(src)?.[1]
    const start = sql.lastIndexOf(`create or replace function public.${l.fn}(`)
    const end = start < 0 ? -1 : sql.indexOf('$$;', sql.indexOf('$$', start) + 2)
    const server = start < 0 || end < 0 ? undefined : l.re.exec(sql.slice(start, end))?.[1]
    if (screen === undefined || server === undefined) {
      fail([`[check-ui] 설명 한도 대조 — ${screen === undefined ? `fieldDescription.ts 의 ${l.name}` : `install.sql ${l.fn} 의 글자 수 검사`} 를 못 찾았다`])
    }
    if (screen !== server) fail([`[check-ui] 설명 한도가 다르다 — 화면 ${l.name} ${screen} · install.sql ${l.fn} ${server}`])
  }
  // 줄 끝 글자 — 화면 LINE_BREAK 의 String.fromCharCode(...) 목록과 서버의 ~ ('[' || chr(n) || … || ']') 목록이 같은지.
  const codesOf = (list) => [...new Set(list.map((n) => Number(n)))].sort((a, b) => a - b).join(',')
  const screenList = /LINE_BREAK\s*=[^\n]*String\.fromCharCode\(([^)]*)\)/.exec(src)?.[1]
  if (!screenList) fail(['[check-ui] 줄 끝 글자 대조 — fieldDescription.ts 의 LINE_BREAK 글자 목록을 못 찾았다'])
  const screenCodes = codesOf(screenList.split(',').map((s) => s.trim()))
  for (const fn of [...new Set(SQL_LIMITS.map((l) => l.fn))]) {
    const start = sql.lastIndexOf(`create or replace function public.${fn}(`)
    const body = start < 0 ? '' : sql.slice(start, sql.indexOf('$$;', sql.indexOf('$$', start) + 2))
    const seg = /~\s*\(\s*'\['\s*((?:\|\|\s*chr\(\d+\)\s*)+)\|\|\s*'\]'\s*\)/.exec(body)?.[1]
    if (!seg) fail([`[check-ui] 줄 끝 글자 대조 — install.sql ${fn} 의 줄 끝 글자 검사를 못 찾았다`])
    const serverCodes = codesOf([...seg.matchAll(/chr\((\d+)\)/g)].map((m) => m[1]))
    if (serverCodes !== screenCodes) fail([`[check-ui] 줄 끝 글자가 다르다 — 화면 ${screenCodes} · install.sql ${fn} ${serverCodes}`])
  }
}

// 현재 어긋남 모으기
const hits = [] // { rule, file, line }
for (const abs of [...walk(SRC), ...MOCK_SCREENS, ...walk(SUPPORT_SRC)]) {
  const rel = path.relative(SRC, abs).split(path.sep).join('/')
  const text = fs.readFileSync(abs, 'utf8')
  for (const r of RULES) {
    if (rel.startsWith(UI_DIR) && !r.alsoUi) continue
    // 스타일 파일(.css)은 색만 본다 — 색 값은 theme.css 한 곳에 둔다(EXEMPT).
    if (rel.endsWith('.css') && r.id !== 'U25') continue
    if (rel.startsWith('mock/') && !r.terms) continue
    if (rel.startsWith('../') && !r.terms && !r.web) continue
    if (EXEMPT[r.id]?.includes(rel)) continue
    for (const m of r.find(text, rel)) hits.push({ rule: r, file: rel, line: text.slice(0, m.index).split('\n').length })
  }
}
const counts = {}
for (const h of hits) counts[`${h.rule.id}|${h.file}`] = (counts[`${h.rule.id}|${h.file}`] ?? 0) + 1

if (args.has('--list')) {
  for (const r of RULES) {
    const mine = hits.filter((h) => h.rule === r)
    console.log(`${r.id} ${r.name} — ${mine.length}곳 → ${r.fix}`)
    for (const h of mine) console.log(`   ${shown(h.file)}:${h.line}`)
  }
  process.exit(0)
}

const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null

// 규칙을 새로 넣거나 넓힐 때만 — 그 규칙의 지금 어긋남을 기준선에 올린다(다른 규칙은 여전히 줄이기만). 이미 있던 화면을
// 한꺼번에 고치지 않고 손볼 때 고치게 하려는 것이다. 몇 곳을 올렸는지 출력하니 그 숫자를 보고에 적는다.
const addRule = process.argv.find((a, i, all) => all[i - 1] === '--add-rule')
if (addRule) {
  if (!RULES.some((r) => r.id === addRule)) fail([`[check-ui] --add-rule ${addRule} — 그런 규칙이 없다`])
  const next = { ...(baseline ?? {}) }
  let added = 0
  for (const [k, n] of Object.entries(counts)) {
    if (k.split('|')[0] !== addRule || n <= (next[k] ?? 0)) continue
    added += n - (next[k] ?? 0)
    next[k] = n
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)))
  fs.writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n')
  console.log(`[check-ui] ${addRule} 기준선에 ${added}곳을 올렸다.`)
  process.exit(0)
}

if (args.has('--update-baseline')) {
  if (baseline) {
    const grew = Object.keys(counts).filter((k) => counts[k] > (baseline[k] ?? 0))
    if (grew.length) fail([`[check-ui] 기준선은 줄일 수만 있다. 늘어난 곳: ${grew.join(', ')} — 고치거나, 정말 예외면 EXEMPT 에 이유와 함께 적는다.`])
  }
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
  fs.writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n')
  console.log(`[check-ui] 기준선 ${Object.values(counts).reduce((s, n) => s + n, 0)}곳으로 적었다.`)
  process.exit(0)
}

if (!baseline) fail(['[check-ui] 기준선 파일이 없다 — node scripts/check-ui.mjs --update-baseline 으로 만든다.'])

const added = []
for (const [k, n] of Object.entries(counts)) {
  const before = baseline[k] ?? 0
  if (n > before) {
    const [id, file] = k.split('|')
    const r = RULES.find((x) => x.id === id)
    const lines = hits.filter((h) => h.rule.id === id && h.file === file).map((h) => h.line).join(', ')
    added.push(`  ${id} ${r.name}: ${shown(file)} (${before}곳 → ${n}곳, ${lines}번째 줄) → ${r.fix}`)
  }
}
const shrunk = Object.keys(baseline).filter((k) => (counts[k] ?? 0) < baseline[k])

if (added.length) {
  fail(['[check-ui] 콘솔 화면이 공용 꼴에서 새로 벗어났다(규칙: .claude/rules/console.md):', ...added])
}
if (shrunk.length) {
  fail([`[check-ui] 어긋남이 줄었다(${shrunk.join(', ')}). node scripts/check-ui.mjs --update-baseline 으로 기준선을 줄인다.`])
}
const left = Object.values(baseline).reduce((s, n) => s + n, 0)
console.log(`[check-ui] 통과 — 새 어긋남 없음(정리 대기 ${left}곳, --list 로 보기)`)

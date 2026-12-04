// 가짜 데이터 모드 맨 위 띠 + "게시" 버튼 + 실제 반영 상태.
// 게시는 미리보기 서버(scripts/mock-server.mjs)가 고른 게시 묶음만 콘솔 화면과 SDK·DB 변경 커밋으로 나눠 한 번에 푸시한다.
// 묶음은 세션(역할)마다 하나다 — 여러 세션이 같은 폴더에서 일해도 끝난 쪽만 골라 올린다.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { UploadCloud, ExternalLink, ChevronDown, ChevronUp, RefreshCw, Check, X, Loader2, CheckCircle2, XCircle, AlertCircle } from 'lucide-react'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'

type Pending = { status: string; file: string; orig?: string; hash: string }
type Group = { files: Pending[]; message: string; lines: { added: number; removed: number } }
type Batch = {
  name: string; label: string
  console: Group & { deploys: boolean }
  sdk: Group
  messages: string
  /** 다른 역할도 고친 파일 — by 의 묶음과 함께 골라야 게시된다. */
  foreign: { file: string; by: string[]; labels: string[] }[]
  blocked: string[]
  /** 한 세션이 넣은 줄이 그 뒤 다른 세션의 수정으로 사라진 파일(덮어쓰기 의심). after 가 null 이면 기록 밖에서 사라졌다. */
  lost: { path: string; by: string; after: string | null; missing: string[] }[]
  sdkChanged: boolean
  /** 콘솔 화면이 들었는데 「새 기능」(src/changelog.ts)에 오늘 항목이 없다. 알리기만 한다. */
  changelogMissing?: boolean
}
type PublishStatus = {
  ok: boolean; error?: string
  batches: Batch[]
  /** 어느 묶음에도 안 든 변경 — 이번 게시에 안 올라간다. */
  others: { status: string; file: string; orig?: string }[]
  unpushed: { hash: string; full: string; subject: string }[]
  version: { before: string; now: string; withSdk: string[]; withoutSdk: string[] }
  tagsToPush: string[]
}
const batchSize = (b: Batch) => b.console.files.length + b.sdk.files.length
type PublishResult = { ok: boolean; commits?: { kind: string; hash: string }[]; tags?: string[]; version?: string; alsoPushed?: number; error?: string }
type Phase = 'unpushed' | 'starting' | 'running' | 'failed' | 'propagating' | 'live' | 'elsewhere' | 'unknown'
type Deploy = {
  ok: boolean; error?: string; checkedAt: string; phase: Phase
  console: { sha: string; committedAt: string; subject: string; pushed: boolean }
  run: {
    status?: string; conclusion?: string | null; url?: string; createdAt?: string; updatedAt?: string; error?: boolean
    steps?: { done: number; total: number; current: string | null } | null
  } | null
  live: { sha?: string; builtAt?: string | null; current?: boolean; error?: boolean } | null
  waiting: { console: number; sdk: number; unpushed: number }
  liveUrl: string; actionsUrl: string
}

declare global {
  interface Window { __PUBLISH_TOKEN?: string }
}

async function call<T>(path: string, method: 'GET' | 'POST', payload?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'x-publish-token': window.__PUBLISH_TOKEN ?? '', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  })
  const body = (await res.json().catch(() => null)) as T | null
  if (!body) throw new Error('미리보기 서버가 응답하지 않습니다. npm run preview:mock 으로 띄웠는지 확인하세요.')
  return body
}

const STATUS_LABEL: Record<string, string> = { M: '수정', A: '추가', D: '삭제', '??': '새 파일', R: '이름 변경' }

const timeText = (iso: string | null | undefined) => {
  if (!iso) return '-'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

/** 띠의 상태 표시. label 은 지금 상태 한 마디, detail 은 진행 단계, time 은 걸린·지난 시간. */
type Summary = { label: string; tone: 'ok' | 'busy' | 'warn' | 'bad'; detail?: string; time?: string }

/** 몇 초·몇 분 걸렸는지. */
const durationText = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}

const BUSY: Phase[] = ['starting', 'running', 'propagating']

/**
 * 게시를 누른 뒤 서버 상태가 따라오기 전까지 화면이 먼저 보여 줄 단계.
 * pushing: 커밋·푸시 중. pushed: 올렸고 배포 상태 조회가 아직 새 커밋을 못 봤다(앞 판 상태가 돌아오는 동안).
 */
type Local = { stage: 'pushing' | 'pushed'; hash: string; at: number }

/** 띠에 보일 실제 반영 상태. 올릴 변경 수는 따로 보인다. elapsed 는 배포를 시작한 지 얼마나 됐는지(진행 중일 때만). */
function summarize(d: Deploy | null, failed: string, elapsed: string, finished: string, local: Local | null): Summary {
  if (local) return { label: local.stage === 'pushing' ? '올리는 중' : '배포 대기', tone: 'busy', ...(elapsed ? { time: `${elapsed}째` } : {}) }
  if (failed) return { label: '상태 확인 실패', tone: 'warn' }
  if (!d) return { label: '확인 중', tone: 'busy' }
  const since = elapsed ? `${elapsed}째` : undefined
  const at = (s: Summary) => (since ? { ...s, time: since } : s)
  switch (d.phase) {
    case 'starting': return at({ label: '배포 대기', tone: 'busy' })
    case 'running': {
      const st = d.run?.steps
      return at({ label: '배포 중', tone: 'busy', ...(st ? { detail: `${st.done + 1}/${st.total}${st.current ? ` ${st.current}` : ''}` } : {}) })
    }
    case 'propagating': return at({ label: '반영 대기', tone: 'busy', detail: '배포 끝' })
    case 'failed': return { label: '배포 실패', tone: 'bad' }
    case 'live': return finished ? { label: '반영 완료', tone: 'ok', time: finished } : { label: '실제 콘솔 최신', tone: 'ok' }
    case 'unpushed': return { label: 'GitHub 에 안 올라감', tone: 'warn' }
    case 'elsewhere': return { label: '다른 PC 에서 올린 버전', tone: 'warn' }
    default: return { label: '버전 확인 불가', tone: 'warn' }
  }
}

// 상태 아이콘 색. 진행 중이면 돈다.
function StatusIcon({ tone }: { tone: Summary['tone'] }) {
  if (tone === 'ok') return <CheckCircle2 className="w-3.5 h-3.5 text-[#047857]" />
  if (tone === 'busy') return <Loader2 className="w-3.5 h-3.5 text-[#1d4ed8] animate-spin" />
  if (tone === 'bad') return <XCircle className="w-3.5 h-3.5 text-[#dc2626]" />
  return <AlertCircle className="w-3.5 h-3.5 opacity-70" />
}

function FileGroup({ title, note, group }: { title: string; note?: string | undefined; group: Group }) {
  // 요약 첫 줄(제목)만 늘 보이고, 나머지 줄과 파일 목록은 눌러서 펼친다 — 다 펼쳐 두면 확인 창이 화면보다 길어진다.
  const [open, setOpen] = useState(false)
  if (group.files.length === 0) return null
  // 요약 글: 첫 줄은 제목, 나머지 "- " 줄은 항목.
  const [headline = '', ...rest] = group.message.split('\n').map((l) => l.trim()).filter(Boolean)
  const details = rest.map((l) => l.replace(/^[-•]\s*/, ''))
  return (
    <div className="rounded-lg border border-neutral-200">
      <button type="button" onClick={() => setOpen((v) => !v)}
        className="w-full flex items-start gap-3 px-3.5 py-3 text-left hover:bg-neutral-50 rounded-lg">
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="flex items-center gap-2 text-xs">
            <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-600 font-medium whitespace-nowrap">{title}</span>
            <span className="text-neutral-500 whitespace-nowrap">
              파일 {group.files.length}개 · <span className="text-emerald-700">+{group.lines.added}</span> <span className="text-red-600">−{group.lines.removed}</span>줄
            </span>
          </span>
          <span className="block text-[15px] font-semibold leading-snug text-neutral-900">{headline || '요약이 없습니다'}</span>
          {note && <span className="block text-xs text-neutral-500">{note}</span>}
        </span>
        {open ? <ChevronUp className="w-4 h-4 mt-1 shrink-0 text-neutral-400" /> : <ChevronDown className="w-4 h-4 mt-1 shrink-0 text-neutral-400" />}
      </button>
      {open && (
        <div className="border-t border-neutral-100 px-3.5 py-3 space-y-3">
          {details.length > 0 && (
            <ul className="list-disc pl-4 space-y-1.5 text-[13px] leading-relaxed text-neutral-700 marker:text-neutral-400">
              {details.map((d, i) => <li key={i}>{d}</li>)}
            </ul>
          )}
          <p className="text-xs font-medium text-neutral-500">바뀐 파일</p>
          <ul className="max-h-32 overflow-y-auto rounded border border-neutral-200 divide-y divide-neutral-100 text-xs">
            {group.files.map((f) => (
              <li key={f.file} className="flex gap-2 px-2 py-1">
                <span className="w-14 shrink-0 text-neutral-500">{STATUS_LABEL[f.status] ?? f.status}</span>
                <span className="truncate font-mono text-neutral-800">{f.orig ? `${f.orig} → ${f.file}` : f.file}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/** 마지막 게시 버전에서 어느 자리가 올랐는지로 붙이는 이름 — 가운데 자리는 게임 코드를 고쳐야 받을 수 있는 변경에만 올린다. */
function versionKind(before: string, v: string): string {
  if (v === before) return '올리지 않음'
  const [a = 0, b = 0] = before.split('.').map(Number)
  const [x = 0, y = 0] = v.split('.').map(Number)
  return x > a ? '큰 변경' : y > b ? '게임 코드 수정' : '고침·기능 추가'
}

/** 게시할 SDK 판 번호 고르기. 게시 한 번에는 한 단계만 오를 수 있어 고를 수 있는 판만 보인다. */
function VersionPicker({ info, value, onChange }: { info: { before: string; choices: string[]; sdkChanged: boolean }; value: string; onChange: (v: string) => void }) {
  return (
    <div className="rounded-lg border border-neutral-200 px-3.5 py-3 space-y-2">
      <div className="flex items-center gap-2 text-xs">
        <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-600 font-medium whitespace-nowrap">SDK 버전</span>
        <span className="text-neutral-500 whitespace-nowrap">마지막 게시 {info.before || '-'}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {info.choices.map((v) => (
          <button key={v} type="button" onClick={() => onChange(v)}
            className={['px-3 py-1.5 rounded-md border text-sm whitespace-nowrap',
              value === v ? 'border-[#1677ff] bg-brand-soft text-[#1677ff] font-medium' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'].join(' ')}>
            <span className="tabular-nums">{v}</span>
            <span className="ml-1.5 text-xs opacity-70">{versionKind(info.before, v)}</span>
          </button>
        ))}
      </div>
      <p className="text-xs text-neutral-500">
        {info.sdkChanged ? '게임이 받는 SDK 코드가 바뀌어 버전을 올려야 합니다. ' : ''}
        올린 버전은 게임에서 골라 받을 수 있습니다.
      </p>
    </div>
  )
}

type StepState = 'done' | 'busy' | 'todo' | 'bad'

function StepMark({ state }: { state: StepState }) {
  if (state === 'done') return <span className="w-5 h-5 rounded-full bg-emerald-600 text-white grid place-items-center shrink-0"><Check className="w-3 h-3" strokeWidth={3} /></span>
  if (state === 'bad') return <span className="w-5 h-5 rounded-full bg-red-600 text-white grid place-items-center shrink-0"><X className="w-3 h-3" strokeWidth={3} /></span>
  if (state === 'busy') return <span className="w-5 h-5 rounded-full border-2 border-blue-500 grid place-items-center shrink-0"><Loader2 className="w-3 h-3 text-blue-600 animate-spin" /></span>
  return <span className="w-5 h-5 rounded-full border-2 border-neutral-300 shrink-0" />
}

/** 진행 표시의 한 칸 — 동그라미 + 이름 + 한 줄 설명. 마지막 칸이 아니면 오른쪽으로 이음선. */
function Step({ label, state, last, children }: { label: string; state: StepState; last?: boolean; children?: ReactNode }) {
  return (
    <li className="flex-1 min-w-0">
      <div className="flex items-center gap-2">
        <StepMark state={state} />
        <span className="text-[13px] font-medium text-neutral-900 whitespace-nowrap">{label}</span>
        {!last && <span className={`flex-1 h-px ${state === 'done' ? 'bg-emerald-500' : 'bg-neutral-200'}`} />}
      </div>
      <div className="pl-7 pr-3 mt-0.5 text-xs text-neutral-500 truncate">{children}</div>
    </li>
  )
}

// 게시 서버가 실제 서버 대조를 돌리는 파일(scripts/live-check.mjs 와 같은 범위).
const SERVER_FILE = /^(Samples~\/DatabaseSetup\/(SQL|EdgeFunctions)\/|Admin~\/supabase\/functions\/)/

export function PublishBar() {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<PublishStatus | null>(null)
  const [error, setError] = useState('')
  const [local, setLocal] = useState<Local | null>(null)
  const [publishError, setPublishError] = useState('')
  const [done, setDone] = useState<PublishResult | null>(null)
  const [deploy, setDeploy] = useState<Deploy | null>(null)
  const [deployError, setDeployError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [version, setVersion] = useState('')
  // 서버 쪽 파일이 든 게시는 실제 서버 대조로 1~2분 걸린다 — 그동안 무엇을 하는지 보인다.
  const [serverCheck, setServerCheck] = useState(false)
  // 올릴 묶음. 창을 열면 내용이 있는 묶음을 모두 고른다 — 묶음은 세션이 일을 마쳤을 때만 적으므로 고른 채로 두는 게 보통이다.
  const [picked, setPicked] = useState<string[]>([])

  const chosen = useMemo(() => status?.batches.filter((b) => picked.includes(b.name) && batchSize(b) > 0) ?? [], [status, picked])
  const sdkChanged = chosen.some((b) => b.sdkChanged)
  const versionInfo = status && {
    before: status.version.before,
    choices: sdkChanged ? status.version.withSdk : status.version.withoutSdk,
    sdkChanged,
  }
  // 고른 묶음에 따라 고를 수 있는 판이 달라진다 — 지금 판이 범위 밖이 되면 고쳐 고른다.
  const choicesKey = versionInfo?.choices.join(',') ?? ''
  useEffect(() => {
    if (!status || !choicesKey) return
    const choices = choicesKey.split(',')
    setVersion((cur) => (choices.includes(cur) ? cur
      : choices.includes(status.version.now) ? status.version.now
      : choices.find((c) => c !== status.version.before) ?? status.version.now))
  }, [status, choicesKey])
  // 다른 역할도 고친 파일인데 그 역할 묶음을 안 골랐으면 못 올린다 — 서버도 같은 이유로 거절한다.
  const mixed = chosen.flatMap((b) => b.foreign
    .map((x) => ({ file: x.file, labels: x.labels.filter((_, i) => !picked.includes(x.by[i] ?? '')) }))
    .filter((x) => x.labels.length))
  const blocked = chosen.flatMap((b) => b.blocked)
  const changelogMissing = chosen.some((b) => b.changelogMissing)
  // 두 묶음에 다 든 파일은 같은 의심이 두 번 온다 — 파일·사라진 줄로 한 번만.
  const lost = [...new Map(chosen.flatMap((b) => b.lost).map((c) => [`${c.path}|${c.missing.join('\n')}`, c])).values()]
  const [ackLost, setAckLost] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const d = await call<Deploy>('/__publish/deploy', 'GET')
      if (!d.ok) throw new Error(d.error ?? '')
      setDeploy(d); setDeployError('')
    } catch (e) {
      setDeployError(e instanceof Error ? e.message : '확인하지 못했습니다.')
    }
  }, [])

  // 배포가 진행 중이거나 방금 게시해 아직 반영 전이면 3초마다, 아니면 1분마다 다시 본다.
  const phase = deploy?.phase
  const watching = !!local || (!!phase && BUSY.includes(phase)) || (!!done && phase !== 'live' && phase !== 'failed')

  // 푸시한 뒤에 새로 확인한 상태가 오면 화면이 먼저 그리던 단계를 내려놓는다 — 서버는 푸시 때 앞 결과를 버리므로
  // 그 뒤의 응답은 새 커밋 기준이다(커밋 번호 대조는 짧은 번호 길이가 달라 어긋날 수 있어 쓰지 않는다).
  const checkedAt = deploy?.checkedAt ?? ''
  useEffect(() => {
    if (local?.stage === 'pushed' && checkedAt && Date.parse(checkedAt) >= local.at) setLocal(null)
  }, [local, checkedAt])
  useEffect(() => {
    void refresh()
    const id = window.setInterval(() => void refresh(), watching ? 3_000 : 60_000)
    return () => window.clearInterval(id)
  }, [refresh, watching])

  // 지난 시간 표시를 1초마다 다시 그린다(진행 중일 때만).
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!watching) return
    const id = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(id)
  }, [watching])

  // 게시한 순간부터 실제 콘솔에 반영될 때까지 걸린 시간.
  const [publishedAt, setPublishedAt] = useState<number | null>(null)
  const [finished, setFinished] = useState('')
  // 게시한 뒤에 확인한 상태로만 잰다 — 앞 판의 "반영됨"을 보고 0초로 끝내지 않게.
  useEffect(() => {
    if (publishedAt && !local && phase === 'live' && !finished && checkedAt && Date.parse(checkedAt) >= publishedAt) {
      setFinished(durationText(Date.now() - publishedAt))
    }
  }, [publishedAt, local, phase, finished, checkedAt])
  const startedAt = publishedAt ?? (deploy?.run?.createdAt ? Date.parse(deploy.run.createdAt) : null)
  const elapsed = watching && startedAt ? durationText(now - startedAt) : ''

  const openDialog = useCallback(async () => {
    setError('')
    setStatus(null)
    setOpen(true)
    try {
      const s = await call<PublishStatus>('/__publish/status', 'GET')
      if (!s.ok) throw new Error(s.error ?? '게시할 내용을 읽지 못했습니다.')
      setPicked(s.batches.filter((b) => batchSize(b) > 0).map((b) => b.name))
      setVersion('')
      setAckLost(false)
      setStatus(s)
    } catch (e) {
      setError(e instanceof Error ? e.message : '게시할 내용을 읽지 못했습니다.')
    }
  }, [])

  // 누르는 즉시 창을 닫고 진행 표시를 연다 — 커밋·푸시가 끝날 때까지 앞 판 상태로 멈춰 보이지 않게.
  const publish = useCallback(async () => {
    if (!status) return
    // 이 창에서 본 목록·내용만 올린다 — 그사이 바뀌었으면 서버가 거절한다. 두 묶음에 다 든 파일은 한 번만 센다.
    const seen = [...new Map(chosen.flatMap((b) => [...b.sdk.files, ...b.console.files])
      .map((f) => [f.file, { file: f.file, hash: f.hash }])).values()]
    // 콘솔 화면 코드가 없으면 실제 콘솔은 다시 배포되지 않는다 — 배포 단계를 기다리지 않는다.
    const deploys = chosen.some((b) => b.console.files.length > 0 && b.console.deploys)
    setServerCheck(seen.some((f) => SERVER_FILE.test(f.file)))
    setOpen(false)
    setExpanded(true)
    setPublishError('')
    setDone(null)
    setFinished('')
    setPublishedAt(Date.now())
    setLocal({ stage: 'pushing', hash: '', at: Date.now() })
    try {
      const r = await call<PublishResult>('/__publish', 'POST', {
        batches: chosen.map((b) => b.name), files: seen, unpushed: status.unpushed.map((c) => c.full),
        messages: chosen.map((b) => b.messages), version, ackLost: lost.length > 0 && ackLost,
      })
      if (!r.ok) throw new Error(r.error ?? '게시하지 못했습니다.')
      const hash = r.commits?.find((c) => c.kind === 'console')?.hash ?? ''
      setLocal(deploys && hash ? { stage: 'pushed', hash, at: Date.now() } : null)
      setDone(r)
      void refresh()
    } catch (e) {
      setLocal(null)
      setPublishedAt(null)
      setPublishError(e instanceof Error ? e.message : '게시하지 못했습니다.')
      void refresh()
    }
  }, [refresh, status, version, chosen, lost.length, ackLost])

  const summary = summarize(deploy, deployError, elapsed, finished, local)
  const waitingCount = deploy ? deploy.waiting.console + deploy.waiting.sdk + deploy.waiting.unpushed : 0
  const nothingButTags = !!status && chosen.length === 0 && status.unpushed.length === 0
  const empty = nothingButTags && status.tagsToPush.length === 0
  const run = deploy?.run
  const runState: 'done' | 'busy' | 'todo' | 'bad' = phase === 'starting' || phase === 'running' ? 'busy'
    : phase === 'failed' ? 'bad'
    : run?.conclusion === 'success' ? 'done' : 'todo'
  const runText = phase === 'starting' ? '시작 기다리는 중'
    : phase === 'running'
      ? `진행 중${run?.steps ? ` · ${run.steps.done + 1}/${run.steps.total} 단계${run.steps.current ? ` ${run.steps.current}` : ''}` : ''}`
    : phase === 'failed' ? '실패'
    : run?.conclusion === 'success'
      ? `성공${run.createdAt && run.updatedAt ? ` · ${durationText(Date.parse(run.updatedAt) - Date.parse(run.createdAt))} 걸림` : ''}`
    : run?.error ? '배포 기록을 읽지 못했습니다' : '배포 기록 없음'
  const liveState: 'done' | 'busy' | 'todo' = deploy?.live?.current ? 'done' : phase === 'propagating' ? 'busy' : 'todo'

  return (
    <>
      {/* 띠는 화면 모드를 따르지 않는다 — 색 이름(amber 등)은 어두운 화면에서 값이 바뀌어 글자만 뒤집히므로 띠 안은 고정 색으로 쓴다. */}
      <div className="bg-[#fbbf24] text-[#451a03] text-xs">
        {/* 좁은 화면에서는 상태·게시 버튼이 다음 줄로 내려간다 — 한 줄에 우겨 넣으면 게시 버튼이 화면 밖으로 밀린다. */}
        <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-8 py-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold whitespace-nowrap">미리보기</span>
          <span className="text-[#451a03]/70 truncate hidden sm:inline">가짜 데이터로 보는 화면 · 실제 서버와 연결되지 않습니다</span>
          <button type="button" onClick={() => setExpanded((v) => !v)}
            title={deploy ? `마지막 확인 ${timeText(deploy.checkedAt)} · 눌러서 자세히` : undefined}
            className="ml-auto inline-flex items-center gap-1.5 h-6 rounded-full hover:bg-[#451a03]/10 pr-1 whitespace-nowrap">
            {/* 지금 상태 — 아이콘 · 한 마디 · 진행 단계 · 시간 */}
            <span className="inline-flex items-center gap-1.5 h-6 pl-2 pr-2.5 rounded-full bg-[#451a03]/10 font-semibold">
              <StatusIcon tone={summary.tone} />
              {summary.label}
              {summary.detail && <span className="font-normal opacity-70">{summary.detail}</span>}
              {summary.time && <span className="font-normal tabular-nums opacity-70">{summary.time}</span>}
            </span>
            {/* 올릴 변경 수 — 있을 때만 */}
            {waitingCount > 0 && (
              <span className="inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded-full bg-[#451a03]/10">
                올릴 변경
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#451a03] text-[#fffbeb] text-[11px] font-semibold grid place-items-center tabular-nums">{waitingCount}</span>
              </span>
            )}
            {expanded ? <ChevronUp className="w-3.5 h-3.5 opacity-60" /> : <ChevronDown className="w-3.5 h-3.5 opacity-60" />}
          </button>
          <button type="button" onClick={() => void openDialog()} disabled={local?.stage === 'pushing'}
            className="inline-flex items-center gap-1 h-6 px-3 rounded-full bg-[#451a03] text-[#fffbeb] hover:bg-[#78350f] whitespace-nowrap font-medium disabled:opacity-50">
            <UploadCloud className="w-3.5 h-3.5" /> 게시
          </button>
        </div>
      </div>

      {expanded && (
        <div className="bg-white border-b border-neutral-200">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 space-y-3">
            {publishError && <p className="text-xs text-red-600 whitespace-pre-line">{publishError}</p>}
            {deployError && <p className="text-xs text-red-600">{deployError}</p>}
            {local ? (
              <ol className="flex gap-2">
                <Step label="GitHub 에 올림" state={local.stage === 'pushing' ? 'busy' : 'done'}>
                  {local.stage === 'pushing' ? (serverCheck ? '실제 서버 대조 후 올리는 중' : '커밋하고 올리는 중') : `${local.hash} · 방금`}
                </Step>
                <Step label="배포" state={local.stage === 'pushing' ? 'todo' : 'busy'}>
                  {local.stage === 'pushing' ? '올린 뒤 시작' : '시작 기다리는 중'}
                </Step>
                <Step label="실제 콘솔 반영" state="todo" last>{`이전 버전 (${deploy?.live?.sha ?? '-'})`}</Step>
              </ol>
            ) : deploy && (
              <ol className="flex gap-2">
                <Step label="GitHub 에 올림" state={deploy.console.pushed ? 'done' : 'todo'}>
                  {deploy.console.pushed ? `${deploy.console.sha} · ${timeText(deploy.console.committedAt)}` : '아직 안 올라감'}
                </Step>
                <Step label="배포" state={runState}>{runText}</Step>
                <Step label="실제 콘솔 반영" state={liveState} last>
                  {deploy.live?.error ? '버전 정보를 읽지 못했습니다'
                    : deploy.live?.current ? `반영됨 · ${timeText(deploy.live.builtAt)}`
                    : phase === 'propagating' ? '새 버전이 퍼지는 중'
                    : phase === 'elsewhere' ? `다른 PC 에서 올린 버전 (${deploy.live?.sha ?? '-'})`
                    : `이전 버전 (${deploy.live?.sha ?? '-'})`}
                </Step>
              </ol>
            )}
            <div className="flex items-center gap-4 text-xs text-neutral-500 border-t border-neutral-100 pt-2">
              {deploy && (
                <span className="min-w-0 flex-1 truncate">
                  마지막 변경 <span className="text-neutral-700">{deploy.console.subject}</span>
                </span>
              )}
              {deploy && (
                <span className="whitespace-nowrap">
                  올릴 변경 {deploy.waiting.console + deploy.waiting.sdk + deploy.waiting.unpushed
                    ? `${deploy.waiting.console + deploy.waiting.sdk + deploy.waiting.unpushed}개`
                    : '없음'}
                </span>
              )}
              <span className="inline-flex items-center gap-3 whitespace-nowrap">
                {run?.url && (
                  <a href={run.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-neutral-800">
                    배포 기록 <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {deploy && (
                  <a href={deploy.liveUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-neutral-800">
                    실제 콘솔 <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <button type="button" onClick={() => void refresh()} className="inline-flex items-center gap-1 hover:text-neutral-800">
                  <RefreshCw className="w-3 h-3" /> {timeText(deploy?.checkedAt)} 확인
                </button>
              </span>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={open}
        title="변경을 게시할까요?"
        description="콘솔 화면은 몇 분 뒤 모든 게임의 실제 운영 콘솔에 반영됩니다. SDK 변경은 GitHub 에 올라가 게임이 패키지를 새로 받을 때 반영됩니다."
        confirmLabel="게시"
        confirmDisabled={!status || empty || blocked.length > 0 || mixed.length > 0 || (lost.length > 0 && !ackLost)}
        error={error || undefined}
        onConfirm={() => void publish()}
        onCancel={() => setOpen(false)}
      >
        {status === null ? (
          !error && <p className="text-sm text-neutral-500">게시할 내용을 확인하는 중…</p>
        ) : empty ? (
          <p className="text-sm text-neutral-600">게시할 변경이 없습니다.</p>
        ) : (
          <div className="space-y-2">
            {changelogMissing && (
              <p className="text-sm text-amber-700">
                콘솔 화면이 바뀌었는데 「새 기능」에 오늘 항목이 없습니다. 운영자가 알아챌 변화면 src/changelog.ts 맨 위에 더해 주세요.
              </p>
            )}
            {blocked.length > 0 && (
              <p className="text-sm text-red-600">
                비밀값이 들었을 수 있는 새 파일이 있어 게시할 수 없습니다: {blocked.join(', ')}
              </p>
            )}
            {mixed.length > 0 && (
              <p className="text-sm text-red-600">
                다른 세션도 고친 파일이 있어 그 세션의 묶음과 함께 골라야 합니다. 그 세션이 이미 닫혔으면 아무 세션에 "역할 해제 역할이름"을 보내면 풀립니다: {mixed.map((x) => `${x.file}(${x.labels.join('·')})`).join(', ')}
              </p>
            )}
            {lost.length > 0 && (
              <div className="rounded-lg border border-[#f59e0b] px-3.5 py-3 space-y-2 text-sm">
                <p className="font-medium text-neutral-900">한 세션이 넣은 내용이 다른 세션이 고친 뒤 사라졌습니다</p>
                <ul className="space-y-1.5 text-neutral-700">
                  {lost.map((c) => (
                    <li key={`${c.path}|${c.missing.join('\n')}`}>
                      <span className="font-mono text-xs">{c.path}</span>
                      <span className="block text-xs text-neutral-500">
                        {c.by} 세션이 넣은 내용 · {c.after ? `${c.after} 세션이 고친 뒤 없음` : '기록 밖에서 없어짐'}
                      </span>
                      <details className="text-xs text-neutral-500">
                        <summary className="cursor-pointer">사라진 줄</summary>
                        <pre className="mt-1 whitespace-pre-wrap break-all font-mono">{c.missing.join('\n')}</pre>
                      </details>
                    </li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 cursor-pointer text-neutral-900">
                  <input type="checkbox" checked={ackLost} className="accent-[#1677ff]" onChange={() => setAckLost((v) => !v)} />
                  확인했고 이대로 올립니다
                </label>
              </div>
            )}
            {status.batches.filter((b) => batchSize(b) > 0).map((b, _, shown) => {
              const groups = (
                <>
                  <FileGroup title="콘솔 화면" group={b.console}
                    note={b.console.deploys ? undefined : '화면 코드는 그대로라 실제 콘솔은 다시 배포되지 않습니다.'} />
                  <FileGroup title="SDK·DB·문서" group={b.sdk} />
                </>
              )
              // 묶음이 하나뿐이면 고를 것이 없다 — 예전처럼 내용만 보인다.
              if (shown.length === 1) return <div key={b.name} className="space-y-2">{groups}</div>
              const on = picked.includes(b.name)
              return (
                <div key={b.name} className={`space-y-2 rounded-lg border p-2 ${on ? 'border-[#1677ff]' : 'border-neutral-200 opacity-60'}`}>
                  <label className="flex items-center gap-2 px-1 text-sm font-medium text-neutral-900 cursor-pointer">
                    <input type="checkbox" checked={on} className="accent-[#1677ff]"
                      onChange={() => setPicked((cur) => (on ? cur.filter((n) => n !== b.name) : [...cur, b.name]))} />
                    {b.label} 세션
                  </label>
                  {groups}
                </div>
              )
            })}
            {status.others.length > 0 && (
              <details className="text-xs text-neutral-500">
                <summary className="cursor-pointer">게시 묶음에 없는 변경 {status.others.length}개는 이번에 올라가지 않습니다</summary>
                <ul className="mt-1 max-h-24 overflow-y-auto font-mono">
                  {status.others.map((f) => <li key={f.file}>{f.orig ? `${f.orig} → ${f.file}` : f.file}</li>)}
                </ul>
              </details>
            )}
            {!nothingButTags && versionInfo && <VersionPicker info={versionInfo} value={version} onChange={setVersion} />}
            {status.tagsToPush.length > 0 && (
              <p className="text-sm text-neutral-700">
                앞 게시에서 못 올린 버전 태그 {status.tagsToPush.join(', ')} 도 함께 올라갑니다.
              </p>
            )}
            {status.unpushed.length > 0 && (
              <div className="space-y-1">
                <span className="text-sm font-semibold text-neutral-900">앞서 만들어 둔 커밋 {status.unpushed.length}개도 함께 올라갑니다</span>
                <ul className="text-xs text-neutral-700">
                  {status.unpushed.map((c) => <li key={c.hash} className="font-mono">{c.hash} {c.subject}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>
    </>
  )
}

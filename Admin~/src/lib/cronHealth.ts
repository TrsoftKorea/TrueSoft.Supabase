import type { Tone } from '../components/ui/StatusText'
import { zonedParts } from './gameTime'

/** 자동 작업 화면과 메뉴 숫자가 같은 판정을 쓴다 — 갈라지면 메뉴에 뜬 숫자와 화면의 「확인이 필요한 작업」이 달라진다. */
export type Job = {
  jobname: string
  schedule: string
  active: boolean
  last_start: string | null
  last_end: string | null
  last_status: string | null
  last_message: string | null
  last_success: string | null
  runs_24h: number
  failures_24h: number
  last_failure_message: string | null
}

// pg_cron 일정은 UTC 다. 화면에는 게임 시간대로 보인다(서머타임이 있으면 오늘 기준 시차).
export function scheduleInfo(s: string, tz: string): { text: string; minutes: number | null } {
  const p = s.trim().split(/\s+/)
  const m = p[0] ?? ''
  const h = p[1] ?? ''
  // 매주 한 요일 — 시차로 요일이 바뀔 수 있어 그 요일의 UTC 시각 하나를 게임 시간대로 옮겨 읽는다.
  if (p.length === 5 && p[2] === '*' && p[3] === '*' && /^[0-6]$/.test(p[4] ?? '') && /^\d+$/.test(m) && /^\d+$/.test(h)) {
    const now = new Date()
    const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(h), Number(m))
    const at = new Date(base + ((Number(p[4]) - now.getUTCDay() + 7) % 7) * 86_400_000)
    const local = zonedParts(at, tz)
    const day = '일월화수목금토'[local.dow] ?? ''
    return { text: `매주 ${day}요일 ${String(local.hh).padStart(2, '0')}:${String(local.mm).padStart(2, '0')}`, minutes: 7 * 1440 }
  }
  if (p.length !== 5 || p[2] !== '*' || p[3] !== '*' || p[4] !== '*') return { text: s, minutes: null }
  if (m === '*' && h === '*') return { text: '매분', minutes: 1 }
  const every = /^\*\/(\d+)$/.exec(m)
  if (every && h === '*') return { text: `${every[1]}분마다`, minutes: Number(every[1]) }
  if (/^\d+$/.test(m) && h === '*') return { text: `매시 ${m}분`, minutes: 60 }
  if (/^\d+$/.test(m) && /^\d+$/.test(h)) {
    const now = new Date()
    const local = zonedParts(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(h), Number(m))), tz)
    return { text: `매일 ${String(local.hh).padStart(2, '0')}:${String(local.mm).padStart(2, '0')}`, minutes: 1440 }
  }
  return { text: s, minutes: null }
}

export type Health = { label: string; tone: Tone; bad: boolean }

export function healthOf(j: Job, now: number): Health {
  if (!j.active) return { label: '꺼짐', tone: 'muted', bad: true }
  if (j.last_status === 'failed') return { label: '실패', tone: 'bad', bad: true }
  if (!j.last_start) return { label: '최근 기록 없음', tone: 'warn', bad: true }
  // 일정 간격의 두 배가 넘도록 안 돌았으면 작업이 멈춘 것이다. 실패 기록도 안 남아 가장 놓치기 쉽다.
  const { minutes } = scheduleInfo(j.schedule, 'UTC')
  if (minutes !== null && now - new Date(j.last_start).getTime() > (minutes * 2 + 2) * 60_000) {
    return { label: '멈춤', tone: 'bad', bad: true }
  }
  if (j.last_status === 'running' || j.last_status === 'starting') return { label: '도는 중', tone: 'plain', bad: false }
  if (j.failures_24h > 0) return { label: '최근 실패 있음', tone: 'warn', bad: true }
  return { label: '정상', tone: 'ok', bad: false }
}

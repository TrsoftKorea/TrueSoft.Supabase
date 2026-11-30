import { useEffect, useState } from 'react'
import type { ProjectTarget } from './projectTarget'
import { loadGameSettings } from './gameTime'

/**
 * 플레이나누 병행 게임에서 콘솔이 막는 작업과 그 까닭. 나누 쪽을 콘솔이 못 바꿔 두 쪽이 갈린다.
 * 서버(admin-api)가 같은 사유 글자로 거절한다 — 화면은 버튼을 미리 막는 안내일 뿐이다.
 */
export const PLAYNANOO_BLOCKED = {
  withdrawal_cancel_playnanoo: '플레이나누 병행 게임은 게임에서 탈퇴를 취소합니다.',
  withdrawal_delete_playnanoo: '플레이나누 병행 게임은 게임에서 탈퇴합니다.',
  display_name_playnanoo: '플레이나누 병행 게임은 게임에서 닉네임을 바꿉니다.',
  reset_all_playnanoo: '플레이나누 병행 게임은 전체 초기화를 할 수 없습니다.',
} as const

/** 게스트 정리 일수 칸 아래 — 플레이나누 병행이면 DB(ts_guest_inactive_sweep)가 아무것도 지우지 않는다. */
export const PLAYNANOO_GUEST_NOTE = '플레이나누 병행 게임은 정리하지 않습니다.'

/** 「웹에서 계정 삭제」 스위치 아래 — 플레이나누 병행이면 DB 가 웹의 탈퇴 예약·취소를 거절한다(ts_support_withdrawal_status). */
export const PLAYNANOO_WEB_WITHDRAWAL_NOTE = '플레이나누 병행 게임은 웹에서 받지 않습니다.'

/** 서버 오류가 플레이나누로 막힌 것이면 그 까닭, 아니면 null. */
export function playnanooReason(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : ''
  const key = (Object.keys(PLAYNANOO_BLOCKED) as Array<keyof typeof PLAYNANOO_BLOCKED>).find((k) => msg.includes(k))
  return key ? PLAYNANOO_BLOCKED[key] : null
}

/**
 * 플레이나누 병행인지. 설정을 못 읽으면 막지 않는다 — 서버가 다시 막으므로 잘못 실행되지는 않는다.
 */
export function usePlaynanoo(target: ProjectTarget): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let alive = true
    loadGameSettings(target).then((s) => { if (alive) setOn(s.playnanoo === true) }).catch(() => { if (alive) setOn(false) })
    return () => { alive = false }
  }, [target])
  return on
}

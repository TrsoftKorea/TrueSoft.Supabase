import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { callAdmin } from './api'
import type { ProjectTarget } from './projectTarget'
import { StatusText } from '../components/ui/StatusText'
import { own } from './own'

/** 신고 사유 코드 하나 — 이름을 붙인 코드와 신고에 나온 코드 전부, 받은 횟수 순. */
export type ReasonRow = { code: string; label: string | null; count: number }

/**
 * 게임이 흔히 쓰는 사유 코드의 기본 이름 — 운영자가 이름을 붙이지 않아도 영어 코드 대신 보인다. 운영자가 붙인 이름이 먼저다.
 * 운영 기록(lib/paramLabels)도 이 표를 쓴다.
 */
export const DEFAULT_REASON_LABELS: Record<string, string> = {
  spam: '도배', flood: '도배', abuse: '욕설', swearing: '욕설', harassment: '괴롭힘', bullying: '괴롭힘',
  cheat: '부정 행위', cheating: '부정 행위', hack: '해킹', hacking: '해킹', bot: '봇 사용', macro: '매크로',
  nickname: '부적절한 닉네임', inappropriate_name: '부적절한 닉네임', bad_name: '부적절한 닉네임',
  scam: '사기', fraud: '사기', sexual: '음란물', advertising: '광고', ad: '광고', ads: '광고',
  griefing: '게임 방해', afk: '잠수', other: '기타', etc: '기타',
}

/** 사유 이름 — 운영자가 붙인 이름 → 기본 이름 → 없음(null). */
export const reasonName = (code: string, label?: string | null) => label || own(DEFAULT_REASON_LABELS, code) || null

/**
 * 이름이 없는 사유 — 눈에 띄는 「이름 없음」과 작은 코드(어느 사유인지 — 휴대폰에서도 보이게 글자로).
 * 누르면 이름을 붙이는 사유 탭으로 간다.
 */
export function UnnamedReason({ code }: { code: string }) {
  return (
    <Link to="/reports?tab=reasons" className="inline-flex items-baseline gap-1 hover:underline">
      <StatusText tone="warn">이름 없음</StatusText>
      <span className="font-mono text-xs text-neutral-500">{code}</span>
    </Link>
  )
}

/** 사유 이름을 못 불러왔을 때 — 코드로 보이는 까닭을 알린다(「이름 없음」으로 잘못 보이지 않게). */
export const REASON_LABELS_FAILED = '사유 이름을 불러오지 못해 코드로 보입니다.'

/**
 * 사유 코드 → 화면에 보일 이름. 이름 조회가 실패해도 기본 이름·「이름 없음」으로 신고 화면을 계속 쓸 수 있다.
 * 사유가 나오는 곳(신고 목록·플레이어별·사유 탭·플레이어 상세)은 전부 이 labelOf 를 쓴다.
 */
export function useReasonLabels(target: ProjectTarget) {
  const [rows, setRows] = useState<ReasonRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const res = await callAdmin<{ rows: ReasonRow[] }>(target, 'reports.getReasons')
      setRows(Array.isArray(res.rows) ? res.rows : [])
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [target])

  useEffect(() => { void reload() }, [reload])

  const labels = new Map((rows ?? []).filter((r) => r.label).map((r) => [r.code, r.label!]))
  // 아직 못 받았거나 못 불러왔으면 운영자가 붙인 이름이 있는지 모른다 — 기본 이름·「이름 없음」으로 단정하지 않고 코드 그대로
  // (불러오는 중에 「이름 없음」이 잠깐 떴다가 바뀌지 않게, 실패면 화면이 알림을 띄운다).
  const labelOf = (code: string): ReactNode =>
    failed || rows === null ? <span className="font-mono">{code}</span> : reasonName(code, labels.get(code)) ?? <UnnamedReason code={code} />
  return { rows, failed, loading, reload, labelOf }
}

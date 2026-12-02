import { useCallback, useEffect, useState } from 'react'
import { callAdmin } from './api'
import type { ProjectTarget } from './projectTarget'

/** 신고 사유 코드 하나 — 이름을 붙인 코드와 신고에 나온 코드 전부, 받은 횟수 순. */
export type ReasonRow = { code: string; label: string | null; count: number }

/**
 * 사유 코드 → 운영자가 붙인 이름. 이름이 없거나 못 불러왔으면 코드를 그대로 보인다 —
 * 이름 조회가 실패해도 신고 화면은 코드로 계속 쓸 수 있다.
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
  const labelOf = (code: string) => labels.get(code) ?? code
  return { rows, failed, loading, reload, labelOf }
}

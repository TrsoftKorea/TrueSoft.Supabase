import { useCallback, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Select } from './Select'

const PAGE_BUTTON = 'w-7 h-7 inline-flex items-center justify-center rounded border border-neutral-200 disabled:opacity-40 hover:bg-neutral-50'

/** 한 쪽에 보일 줄 수 후보. 서버(admin-api)는 100 을 넘는 값을 받지 않는다. */
export const PAGE_SIZES = [20, 50, 100] as const
export type PageSize = (typeof PAGE_SIZES)[number]
export const DEFAULT_PAGE_SIZE: PageSize = 20

const storageKey = (name: string) => `truebase.pageSize.${name}`

/** 글자·숫자를 후보 줄 수로 — 후보 밖이면 null. 주소·저장값을 읽을 때 쓴다. */
export function toPageSize(v: unknown): PageSize | null {
  const n = Number(v)
  return (PAGE_SIZES as readonly number[]).includes(n) ? (n as PageSize) : null
}

function readStored(name: string): PageSize {
  try {
    return toPageSize(localStorage.getItem(storageKey(name))) ?? DEFAULT_PAGE_SIZE
  } catch {
    return DEFAULT_PAGE_SIZE
  }
}

/**
 * 표마다 고른 줄 수를 이 브라우저에 기억한다 — name 은 표 이름(화면.표). 저장을 못 하는 브라우저면 이번 화면에서만 쓴다.
 * 바꾸면 1쪽으로 가야 하므로 화면은 setPageSize 다음 쪽을 1로 돌린다.
 */
export function usePageSize(name: string): [PageSize, (size: PageSize) => void] {
  const [size, setSize] = useState<PageSize>(() => readStored(name))
  const set = useCallback((s: PageSize) => {
    setSize(s)
    try { localStorage.setItem(storageKey(name), String(s)) } catch { /* 기억만 못 할 뿐 */ }
  }, [name])
  return [size, set]
}

/**
 * 목록 표 아래 바닥 줄 — 왼쪽은 건수 같은 요약(summary), 오른쪽은 줄 수 고르기와 쪽 넘김.
 * 화면마다 같은 줄을 따로 짜던 것(14곳)을 하나로 모았다(scripts/check-ui.mjs U5). 줄 수 고르기는 필수 — 쪽으로 나누는 표는 늘 고를 수 있다.
 */
export function TableFooter({
  summary,
  page,
  totalPages,
  onPageChange,
  pageSize,
  onPageSizeChange,
}: {
  summary: ReactNode
  page: number
  totalPages: number
  onPageChange: (page: number) => void
  pageSize: PageSize
  onPageSizeChange: (size: PageSize) => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-neutral-100 px-5 py-2.5 text-xs text-neutral-500">
      <span>{summary}</span>
      <div className="flex items-center gap-3">
        <Select
          size="compact"
          aria-label="한 쪽에 보일 줄 수"
          value={String(pageSize)}
          onChange={(v) => { const s = toPageSize(v); if (s) onPageSizeChange(s) }}
          options={PAGE_SIZES.map((s) => ({ value: String(s), label: `${s}개씩` }))}
        />
        <div className="flex items-center gap-1">
          <button type="button" aria-label="이전 페이지" disabled={page <= 1} onClick={() => onPageChange(Math.max(1, page - 1))} className={PAGE_BUTTON}>
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 whitespace-nowrap">{page} / {totalPages}</span>
          <button type="button" aria-label="다음 페이지" disabled={page >= totalPages} onClick={() => onPageChange(Math.min(totalPages, page + 1))} className={PAGE_BUTTON}>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}

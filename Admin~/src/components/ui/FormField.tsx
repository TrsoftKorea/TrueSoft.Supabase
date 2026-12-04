import type { ReactNode } from 'react'

/**
 * 입력칸 하나의 묶음 — 위에 칸 이름(12px 회색), 가운데 입력, 아래 안내. 값이 틀렸으면 안내 자리에 빨간 오류를 보인다.
 * 칸 이름 꼴은 여기서만 정한다 — 화면마다 Field 를 따로 짜면 이름 크기·굵기와 안내 간격이 갈렸다(2026-12-04, 네 곳).
 * 검색 줄 안의 칸은 FilterField.
 * <label> 로 감싸지 않는다 — 버튼 묶음(Segmented 등)을 감싸면 이름을 누를 때 첫 버튼이 눌린다.
 */
export function FormField({ label, hint, error, className = '', children }: {
  label: ReactNode
  hint?: ReactNode
  /** 값이 틀렸을 때 안내 대신 보일 글. */
  error?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`min-w-0 space-y-1 ${className}`}>
      <div className="text-xs font-medium text-neutral-500">{label}</div>
      {children}
      {error ? <div className="text-xs text-red-600">{error}</div> : hint ? <div className="text-xs text-neutral-500">{hint}</div> : null}
    </div>
  )
}

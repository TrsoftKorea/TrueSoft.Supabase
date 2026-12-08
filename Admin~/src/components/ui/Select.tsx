import type { SelectHTMLAttributes } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * 고르기 칸(드롭다운). 닫힌 모양만 정한다 — 펼친 목록은 브라우저·휴대폰 기본 그대로 둔다(휴대폰은 화면 아래 고르기 창이 편하다).
 * 테두리·높이·글자 크기는 입력칸(inputCls)과 같고, 브라우저마다 다른 기본 화살표 대신 공용 화살표를 그린다.
 * size: md 는 입력칸 옆(36px), compact 는 표 안·검색 줄의 작은 칸(32px). 폭은 className 으로(w-full·w-40 등) 붙인다.
 */
type Size = 'md' | 'compact'

const SIZE_CLS: Record<Size, string> = {
  md: 'h-9 pl-3 pr-8 rounded-md',
  compact: 'h-8 pl-2 pr-7 rounded',
}

export function Select({ size = 'md', className = '', children, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: Size }) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <select
        className={`w-full min-w-0 appearance-none truncate border border-neutral-300 bg-white text-sm text-neutral-900 outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand disabled:opacity-50 disabled:cursor-not-allowed ${SIZE_CLS[size]}`}
        {...rest}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-neutral-500 ${size === 'md' ? 'right-2.5 w-4 h-4' : 'right-2 w-3.5 h-3.5'}`} />
    </span>
  )
}

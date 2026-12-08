import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'
import { ChevronDown, Loader2, X } from 'lucide-react'

/**
 * 고객센터 웹 공용 부품. 플레이어가 휴대폰으로 보는 창이라 콘솔 부품(src/components/ui)과 크기·색이 달라 따로 둔다 —
 * 본문 15px(text-body), 누르는 칸 44px(h-11), 주 색은 프로젝트 색(--accent).
 * 화면(App.tsx)은 카드·버튼·입력칸을 클래스로 짜지 않고 여기 것을 쓴다. 새 꼴이 필요하면 여기 더하고 콘솔 부품 모음처럼
 * 콘솔 담당이 총괄에 먼저 보인다(.claude/rules/console.md 「새 부품을 만들 때」).
 */

/** 흰 카드. 안쪽 여백은 내용마다 달라 쓰는 쪽이 붙인다(목록이면 divide-y 로 여백 없이). */
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-neutral-200 bg-white ${className}`}>{children}</div>
}

/** 눌러서 들어가는 카드 — 메뉴 칸·문의 목록 한 줄. */
export function CardButton({ className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`w-full text-left rounded-lg border border-neutral-200 bg-white active:bg-neutral-50 ${className}`} {...rest} />
  )
}

const BUTTON_CLS = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-4 h-11 text-sm font-medium disabled:opacity-40'

/** 주 동작 버튼(보내기·로그인 등) — 프로젝트 색 바탕. */
export function AccentButton({ className = '', submit = false, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { submit?: boolean }) {
  return <button type={submit ? 'submit' : 'button'} className={`${BUTTON_CLS} text-white ${className}`} style={{ backgroundColor: 'var(--accent)' }} {...rest} />
}

/** 보조 동작 버튼(취소·다른 방법) — 흰 바탕 테두리. */
export function OutlineButton({ className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`${BUTTON_CLS} border border-neutral-300 bg-white text-neutral-800 active:bg-neutral-50 ${className}`} {...rest} />
}

/** 한 줄 입력칸 꼴. 폭은 쓰는 쪽이 붙이지 않아도 꽉 찬다. */
export const inputCls = 'w-full h-11 rounded-lg border border-neutral-300 bg-white px-3 text-body text-neutral-900 focus:outline-none focus:border-[color:var(--accent)]'
/** 고르기 칸 — 닫힌 모양만 입력칸과 맞추고 펼친 목록은 휴대폰 기본 그대로. 기본 화살표 대신 공용 화살표. */
export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative flex min-w-0 ${className}`}>
      <select
        className="w-full min-w-0 h-11 appearance-none truncate rounded-lg border border-neutral-300 bg-white pl-3 pr-9 text-body text-neutral-900 focus:outline-none focus:border-[color:var(--accent)] disabled:opacity-50"
        {...rest}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-500" />
    </span>
  )
}

/** 여러 줄 입력칸 꼴. */
export const areaCls = 'w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-body text-neutral-900 focus:outline-none focus:border-[color:var(--accent)]'

/** 입력 묶음 — 이름, 칸, 아래 안내. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold text-neutral-700">{label}</h2>
      {children}
      {hint && <div className="text-xs text-neutral-500">{hint}</div>}
    </section>
  )
}

/** 화면 위 알림 띠 — 오류(red)·안내(amber). */
export function Banner({ tone, children, onClose, closeLabel }: { tone: 'red' | 'amber'; children: ReactNode; onClose?: () => void; closeLabel?: string }) {
  const cls = tone === 'red' ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800'
  return (
    <div className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm ${cls}`}>
      <span className="flex-1">{children}</span>
      {onClose && <button type="button" aria-label={closeLabel} onClick={onClose}><X className="w-4 h-4" /></button>}
    </div>
  )
}

/** 불러오는 중 표시. */
export function Spinner({ label }: { label: string }) {
  return (
    <div className="py-16 flex flex-col items-center gap-2 text-sm text-neutral-500">
      <Loader2 className="w-5 h-5 animate-spin" />
      {label}
    </div>
  )
}

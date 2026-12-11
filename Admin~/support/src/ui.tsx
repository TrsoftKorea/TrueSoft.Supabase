import { useEffect, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp, Loader2, X } from 'lucide-react'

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

const CARD_BUTTON_CLS = 'w-full text-left rounded-lg border border-neutral-200 bg-white active:bg-neutral-50'

/** 눌러서 들어가는 카드 — 메뉴 칸·문의 목록 한 줄. */
export function CardButton({ className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`${CARD_BUTTON_CLS} ${className}`} {...rest} />
}

/** CardButton 과 같은 꼴로 다른 주소를 여는 카드(게임 목록 한 줄). */
export function CardLink({ className = '', ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={`block ${CARD_BUTTON_CLS} ${className}`} {...rest} />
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
/**
 * 고르기 칸 — 콘솔 고르기 칸과 같은 꼴로 펼친 목록까지 직접 그린다(기기 기본 고르기 창을 쓰지 않는다).
 * 칸은 입력칸과 같은 44px, 고른 줄은 프로젝트 색 옅은 바탕·프로젝트 색 글자·체크, 줄 44px. 아래 자리가 모자라면 위로 펼친다.
 * 바깥을 누르거나 Esc 로 닫고, ↑↓·Enter 로도 고른다.
 */
export type SelectOption = { value: string; label: ReactNode }
export function Select({ value, onChange, options, className = '', disabled = false, 'aria-label': ariaLabel }: {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  className?: string
  disabled?: boolean
  'aria-label'?: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [up, setUp] = useState(false)
  const boxRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open])
  const openList = () => {
    if (disabled) return
    const r = boxRef.current?.getBoundingClientRect()
    setUp(!!r && window.innerHeight - r.bottom < Math.min(options.length * 44 + 8, 240) && r.top > window.innerHeight - r.bottom)
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    setOpen(true)
  }
  const pick = (v: string) => { if (v !== value) onChange(v); setOpen(false) }
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList() } return }
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(options.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = options[active]; if (o) pick(o.value) }
    else if (e.key === 'Tab') setOpen(false)
  }
  const current = options.find((o) => o.value === value)
  return (
    <span ref={boxRef} className={`relative flex min-w-0 ${className}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className="w-full min-w-0 h-11 flex items-center justify-between gap-2 rounded-lg border bg-white pl-3 pr-3 text-left text-body text-neutral-900 focus:outline-none disabled:opacity-50"
        style={{ borderColor: open ? 'var(--accent)' : undefined }}
      >
        <span className="truncate">{current?.label ?? ''}</span>
        {open ? <ChevronUp aria-hidden className="w-4 h-4 shrink-0 text-neutral-500" /> : <ChevronDown aria-hidden className="w-4 h-4 shrink-0 text-neutral-500" />}
      </button>
      {open && (
        <div
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          className={`absolute left-0 right-0 z-30 max-h-60 overflow-auto rounded-lg border border-neutral-200 bg-white py-1 shadow-lg ${up ? 'bottom-full mb-1' : 'top-full mt-1'}`}
        >
          {options.map((o, i) => {
            const sel = o.value === value
            return (
              <div
                key={o.value}
                role="option"
                aria-selected={sel}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o.value)}
                className={`flex h-11 cursor-pointer items-center justify-between gap-3 px-3 text-body ${sel ? 'font-medium' : i === active ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-700'}`}
                style={sel ? { color: 'var(--accent)', backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)' } : undefined}
              >
                <span className="truncate">{o.label}</span>
                {sel && <Check className="w-4 h-4 shrink-0" />}
              </div>
            )
          })}
        </div>
      )}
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

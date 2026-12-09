import { Children, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEscapeToClose } from './useEscapeToClose'

/**
 * 고르기 칸(드롭다운) — 닫힌 칸과 펼친 목록을 모두 직접 그린다. 휴대폰에서도 기기 기본 고르기 창 대신 같은 상자가 뜬다.
 * 펼친 상자: 흰(어두운 화면은 어두운) 바탕·그림자, 고른 값은 옅은 파란 바탕·파란 글자·체크, 마우스·키보드로 가리킨 줄은 옅은 회색, 줄 36px.
 * 상자는 문서 맨 바깥에 띄워 창·표의 잘림에 안 걸리고, 아래 자리가 모자라면 위로 펼친다.
 * 키보드: 칸에서 ↓·↑·Enter·Space 로 펼치고, ↑↓·Home·End 로 옮기고 Enter 로 고르고, Esc·Tab 으로 닫는다. 글자를 치면 그 글자로 시작하는 줄로 간다.
 * 후보는 options 로 주거나 <option value>이름</option> 을 자식으로 넣는다(조건부 항목·배열 그대로).
 * size: md 는 입력칸 옆(36px), compact 는 표 안·검색 줄의 작은 칸(32px). 폭은 className(w-full·w-40 등).
 */
type Size = 'md' | 'compact'
export type SelectOption = { value: string; label: ReactNode; disabled?: boolean }

const TRIGGER_CLS: Record<Size, string> = {
  md: 'h-9 pl-3 pr-2.5 rounded-md',
  compact: 'h-8 pl-2 pr-2 rounded',
}
const ROW_H = 36
const LIST_MAX_H = 288 // 8줄

function optionsFrom(children: ReactNode): SelectOption[] {
  const out: SelectOption[] = []
  const walk = (node: ReactNode) => {
    Children.forEach(node, (c) => {
      if (!isValidElement(c)) return
      const el = c as ReactElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>
      if (el.type === 'option') {
        const v = el.props.value
        out.push({ value: v === undefined ? String(el.props.children ?? '') : String(v), label: el.props.children ?? '', disabled: !!el.props.disabled })
      } else if (el.props.children !== undefined) walk(el.props.children) // Fragment
    })
  }
  walk(children)
  return out
}

type Place = { left: number; top?: number; bottom?: number; width: number; maxH: number }

/** 칸 아래(모자라면 위)에 붙는 상자 자리. 칸이 움직이면(스크롤·크기 변화) 따라간다. */
function usePopoverPlace(open: boolean, anchor: RefObject<HTMLElement | null>, wantHeight: number): Place | null {
  const [place, setPlace] = useState<Place | null>(null)
  const update = useCallback(() => {
    const a = anchor.current
    if (!a) return
    const r = a.getBoundingClientRect()
    const vh = window.innerHeight
    const below = vh - r.bottom - 8
    const above = r.top - 8
    const up = below < Math.min(wantHeight, 160) && above > below
    const maxH = Math.max(80, Math.min(LIST_MAX_H, up ? above - 4 : below - 4))
    const width = Math.max(r.width, 160)
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    setPlace(up ? { left, bottom: vh - r.top + 4, width, maxH } : { left, top: r.bottom + 4, width, maxH })
  }, [anchor, wantHeight])
  useLayoutEffect(() => {
    if (!open) return
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    // 칸 자체의 크기가 바뀌어도(여러 개 고르기에서 태그가 늘어 줄이 바뀜) 상자가 따라간다.
    const ro = typeof ResizeObserver === 'undefined' || !anchor.current ? null : new ResizeObserver(update)
    if (ro && anchor.current) ro.observe(anchor.current)
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); ro?.disconnect() }
  }, [open, update, anchor])
  return place
}

/** 바깥을 누르면 닫는다 — 칸과 상자 둘 다 "안쪽"이다. */
function useOutsideClose(open: boolean, refs: RefObject<HTMLElement | null>[], onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (refs.some((r) => r.current?.contains(t))) return
      closeRef.current()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open, refs])
}

function ListBox({
  id, options, isSelected, active, setActive, onPick, place, listRef, empty,
}: {
  id: string
  options: SelectOption[]
  isSelected: (v: string) => boolean
  active: number
  setActive: (i: number) => void
  onPick: (o: SelectOption) => void
  place: Place
  listRef: RefObject<HTMLDivElement | null>
  empty?: ReactNode
}) {
  // 키보드로 옮긴 줄이 보이게 상자 안쪽만 굴린다.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, listRef])
  return createPortal(
    <div
      ref={listRef}
      id={id}
      role="listbox"
      style={{ position: 'fixed', left: place.left, top: place.top, bottom: place.bottom, minWidth: place.width, maxHeight: place.maxH }}
      className="z-[70] max-w-[calc(100vw-16px)] overflow-auto rounded-md border border-neutral-200 bg-white py-1 text-sm shadow-lg"
      // 상자를 눌러도 칸의 초점이 빠지지 않게 — 빠지면 Tab 닫기·키보드 조작이 끊긴다.
      onMouseDown={(e) => e.preventDefault()}
    >
      {options.length === 0 && <div className="flex h-9 items-center px-3 text-neutral-400">{empty ?? '없음'}</div>}
      {options.map((o, i) => {
        const sel = isSelected(o.value)
        return (
          <div
            key={o.value}
            data-i={i}
            role="option"
            aria-selected={sel}
            aria-disabled={o.disabled || undefined}
            onMouseEnter={() => setActive(i)}
            onClick={() => !o.disabled && onPick(o)}
            className={[
              'flex items-center justify-between gap-3 px-3 whitespace-nowrap',
              o.disabled ? 'text-neutral-400 cursor-not-allowed' : 'cursor-pointer',
              sel ? 'bg-brand-soft text-brand font-medium' : i === active && !o.disabled ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-700',
            ].join(' ')}
            style={{ height: ROW_H }}
          >
            <span className="truncate">{o.label}</span>
            {sel && <Check className="w-4 h-4 shrink-0" />}
          </div>
        )
      })}
    </div>,
    document.body,
  )
}

const nextEnabled = (opts: SelectOption[], from: number, step: 1 | -1) => {
  for (let i = from + step; i >= 0 && i < opts.length; i += step) if (!opts[i]!.disabled) return i
  return from
}

const labelText = (n: ReactNode) => (typeof n === 'string' || typeof n === 'number' ? String(n) : '')

export function Select({
  value, onChange, options: optionsProp, children, size = 'md', className = '', disabled = false, placeholder, id, title,
  'aria-label': ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  options?: SelectOption[]
  children?: ReactNode
  size?: Size
  className?: string
  disabled?: boolean
  // 고른 값이 후보에 없을 때(아직 안 고름) 칸에 보이는 글.
  placeholder?: ReactNode
  id?: string
  title?: string
  'aria-label'?: string
}) {
  const options = useMemo(() => optionsProp ?? optionsFrom(children), [optionsProp, children])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const btnRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const place = usePopoverPlace(open, btnRef, options.length * ROW_H + 8)
  const close = useCallback(() => setOpen(false), [])
  useEscapeToClose(open, false, close)
  useOutsideClose(open, useMemo(() => [btnRef, listRef], []), close)

  const current = options.find((o) => o.value === value)
  const openList = () => {
    if (disabled) return
    const at = options.findIndex((o) => o.value === value)
    setActive(at >= 0 ? at : nextEnabled(options, -1, 1))
    setOpen(true)
  }
  const pick = (o: SelectOption) => {
    if (o.value !== value) onChange(o.value)
    setOpen(false)
    btnRef.current?.focus()
  }

  const typed = useRef({ text: '', at: 0 })
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList() }
      return
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => nextEnabled(options, a, 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => nextEnabled(options, a, -1)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(nextEnabled(options, -1, 1)) }
    else if (e.key === 'End') { e.preventDefault(); setActive(nextEnabled(options, options.length, -1)) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = options[active]; if (o && !o.disabled) pick(o) }
    else if (e.key === 'Tab') setOpen(false)
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now()
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(), at: now }
      const hit = options.findIndex((o) => !o.disabled && labelText(o.label).toLowerCase().startsWith(typed.current.text))
      if (hit >= 0) setActive(hit)
    }
  }

  const arrowCls = `shrink-0 text-neutral-500 ${size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5'}`
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={[
          'w-full min-w-0 flex items-center justify-between gap-2 border bg-white text-sm text-left outline-none',
          open ? 'border-brand ring-2 ring-brand/30' : 'border-neutral-300 focus-visible:ring-2 focus-visible:ring-brand/30 focus-visible:border-brand',
          'disabled:opacity-50 disabled:cursor-not-allowed',
          TRIGGER_CLS[size],
        ].join(' ')}
      >
        <span className={`truncate ${current ? 'text-neutral-900' : 'text-neutral-400'}`}>{current ? current.label : placeholder ?? ''}</span>
        {open ? <ChevronUp aria-hidden className={arrowCls} /> : <ChevronDown aria-hidden className={arrowCls} />}
      </button>
      {open && place && (
        <ListBox id={listId} options={options} isSelected={(v) => v === value} active={active} setActive={setActive} onPick={pick} place={place} listRef={listRef} />
      )}
    </span>
  )
}

/**
 * 여러 개 고르기 — 칸 안에 고른 것을 태그(× 로 빼기)로 보이고, 칸에 글자를 치면 후보를 거른다.
 * 후보를 누르거나 Enter 로 고르고 빼며, 상자는 열린 채로 남는다. 빈 칸에서 Backspace 는 마지막 태그를 뺀다.
 * max 개를 고르면 나머지 후보는 흐리게 막힌다 — 더 고른 것을 말없이 버리지 않게.
 */
export function MultiSelect({
  values, onChange, options: optionsProp, className = '', disabled = false, empty, max, 'aria-label': ariaLabel,
}: {
  values: string[]
  onChange: (values: string[]) => void
  options: SelectOption[]
  className?: string
  disabled?: boolean
  // 검색에 맞는 후보가 없을 때 상자 글.
  empty?: ReactNode
  max?: number
  'aria-label'?: string
}) {
  const full = max !== undefined && values.length >= max
  const options = useMemo(
    () => (full ? optionsProp.map((o) => (values.includes(o.value) ? o : { ...o, disabled: true })) : optionsProp),
    [optionsProp, full, values],
  )
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const close = useCallback(() => { setOpen(false); setQuery('') }, [])
  useEscapeToClose(open, false, close)
  useOutsideClose(open, useMemo(() => [boxRef, listRef], []), close)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? options.filter((o) => labelText(o.label).toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options
  }, [options, query])
  const place = usePopoverPlace(open, boxRef, shown.length * ROW_H + 8)
  useEffect(() => { setActive((a) => Math.min(a, Math.max(0, shown.length - 1))) }, [shown.length])

  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v
  const toggle = (v: string) => {
    if (values.includes(v)) onChange(values.filter((x) => x !== v))
    else if (!full) onChange([...values, v])
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) setOpen(true); else setActive((a) => nextEnabled(shown, a, 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => nextEnabled(shown, a, -1)) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      const o = shown[active]
      if (open && o && !o.disabled) { toggle(o.value); setQuery('') } else setOpen(true)
    } else if (e.key === 'Backspace' && query === '' && values.length) onChange(values.slice(0, -1))
    else if (e.key === 'Tab') close()
  }

  return (
    <div
      ref={boxRef}
      onClick={() => { if (!disabled) { inputRef.current?.focus(); setOpen(true) } }}
      className={[
        'relative flex min-h-9 min-w-0 flex-wrap items-center gap-1 rounded-md border bg-white py-1 pl-2 pr-2.5 text-sm',
        open ? 'border-brand ring-2 ring-brand/30' : 'border-neutral-300',
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-text',
        className,
      ].join(' ')}
    >
      {values.map((v) => (
        <span key={v} className="inline-flex items-center gap-1 rounded bg-brand-soft px-1.5 text-xs leading-5 font-medium text-brand whitespace-nowrap">
          {labelOf(v)}
          <button
            type="button"
            aria-label={`${labelText(labelOf(v)) || v} 빼기`}
            title="빼기"
            disabled={disabled}
            onClick={(e) => { e.stopPropagation(); onChange(values.filter((x) => x !== v)) }}
            className="-mr-0.5 opacity-60 hover:opacity-100 hover:text-red-500"
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        value={query}
        disabled={disabled}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0) }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-7 min-w-[4rem] flex-1 bg-transparent outline-none"
      />
      {open ? <ChevronUp aria-hidden className="ml-auto w-4 h-4 shrink-0 text-neutral-500" /> : <ChevronDown aria-hidden className="ml-auto w-4 h-4 shrink-0 text-neutral-500" />}
      {open && place && (
        <ListBox
          id={listId}
          options={shown}
          isSelected={(v) => values.includes(v)}
          active={active}
          setActive={setActive}
          onPick={(o) => { toggle(o.value); setQuery(''); inputRef.current?.focus() }}
          place={place}
          listRef={listRef}
          empty={empty}
        />
      )}
    </div>
  )
}

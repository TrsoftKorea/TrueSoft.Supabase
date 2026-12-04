import type { ReactNode } from 'react'
import { X } from 'lucide-react'

/**
 * 상태 색. 정상 초록 · 주의 주황 · 문제 빨강 · 해당 없음 회색, 그리고 문제도 정상도 아닌 보통 상태(미수령 등)는 색 없이.
 * 색을 더 늘리지 않는다 — 색이 많으면 진짜 문제가 묻힌다.
 */
export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'plain'

export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-emerald-600',
  warn: 'text-amber-700',
  bad: 'text-red-600',
  muted: 'text-neutral-400',
  plain: 'text-neutral-900',
}

/** 상태 글자. 정상·보통은 글자색만, 문제(bad)일 때만 옅은 바탕을 깔아 한눈에 띄게 한다. */
export function StatusText({ tone, children }: { tone: Tone; children: ReactNode }) {
  return tone === 'bad'
    // 위아래 여백 없이 줄 높이만 — 바탕을 깐 줄만 표 줄이 높아지지 않게.
    // 바탕은 글자 바깥으로 넓히고(-mx) 글자 시작은 다른 상태 글자와 같은 자리에 둔다 — 한 열에서 왼쪽 끝이 어긋나지 않게.
    ? <span className="-mx-1.5 inline-flex items-center rounded bg-red-50 px-1.5 leading-5 text-red-600 font-medium whitespace-nowrap">{children}</span>
    : <span className={`${TONE_TEXT[tone]} whitespace-nowrap`}>{children}</span>
}

export type TagTone = 'neutral' | 'brand' | 'bad'

const TAG_CLS: Record<TagTone, string> = {
  neutral: 'bg-neutral-100 text-neutral-600',
  brand: 'bg-brand-soft text-brand',
  bad: 'bg-red-50 text-red-600',
}

/**
 * 글자 옆에 붙는 작은 표시(기본·테스트·환불 등). 12px — 화면마다 11px·10px 로 따로 짜면 크기가 갈라진다.
 * 상태 칸 하나를 차지하는 상태는 StatusText, 다른 값 옆에 덧붙는 표시는 이것.
 * 고른 것 목록처럼 하나씩 뺄 수 있는 태그는 onRemove — 끝에 작은 X 가 붙는다(removeLabel 은 X 를 읽어 줄 글).
 */
export function Tag({ tone = 'neutral', title, onRemove, removeLabel = '삭제', children }: {
  tone?: TagTone; title?: string; onRemove?: () => void; removeLabel?: string; children: ReactNode
}) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded px-1.5 text-xs leading-5 font-sans font-medium whitespace-nowrap ${TAG_CLS[tone]}`}>
      {children}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={removeLabel} title={removeLabel} className="-mr-0.5 opacity-60 hover:opacity-100 hover:text-red-500">
          <X className="w-3 h-3" />
        </button>
      )}
    </span>
  )
}

/**
 * 같은 종류 여럿(아이템·언어·권한) — Tag 를 간격 두고 나란히. 가운뎃점·쉼표로 잇지 않는다(쉼표는 "×1,000"과 섞인다).
 * 기본은 한 줄(표 칸), wrap 이면 넘칠 때 다음 줄로 감긴다(이름·값 목록·창 안).
 * 휴대폰 폭에서는 표가 줄마다 카드로 바뀌어 칸 폭이 좁으므로 기본도 감긴다 — 한 줄로 두면 오른쪽이 잘렸다.
 */
export function Tags({ items, wrap = false }: { items: ReactNode[]; wrap?: boolean }) {
  return (
    <span className={`${wrap ? 'flex flex-wrap' : 'inline-flex flex-wrap sm:flex-nowrap align-middle'} gap-x-1.5 gap-y-1`}>
      {items.map((x, i) => <Tag key={i}>{x}</Tag>)}
    </span>
  )
}

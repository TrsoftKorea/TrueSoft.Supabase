import type { ButtonHTMLAttributes } from 'react'
import { Loader2, type LucideIcon } from 'lucide-react'

/**
 * 아이콘 하나짜리 버튼 — 표 줄 끝의 수정·삭제, 줄 안 편집의 확인·취소. 크기(28px 칸·14px 아이콘)와 색은 여기서만 정한다 —
 * 화면마다 w-7·p-1·p-1.5 와 회색 단계를 따로 적어 줄마다 크기와 색이 갈렸다(2026-12-02, 35곳).
 * 글자가 없으니 label 은 꼭 넣는다(마우스를 올리면 보이고 화면 낭독기도 읽는다).
 * 한 줄에 버튼이 여럿이고 어떤 줄엔 없는 버튼이 있으면 그 자리에 IconButtonGap 을 둬 위치가 흔들리지 않게 한다.
 */
type Tone = 'neutral' | 'danger' | 'ok'

const TONE_CLS: Record<Tone, string> = {
  neutral: 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700',
  danger: 'text-neutral-400 hover:bg-red-50 hover:text-red-500',
  ok: 'text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700',
}

export function IconButton({
  icon: Icon,
  label,
  tone = 'neutral',
  busy = false,
  disabled,
  className = '',
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { icon: LucideIcon; label: string; tone?: Tone; busy?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={rest.title ?? label}
      disabled={disabled || busy}
      className={`w-7 h-7 shrink-0 inline-flex items-center justify-center rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent ${TONE_CLS[tone]} ${className}`}
      {...rest}
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
    </button>
  )
}

/** 이 줄에는 없는 아이콘 버튼의 빈자리. */
export function IconButtonGap() {
  return <span className="w-7 h-7 shrink-0 inline-block" aria-hidden />
}

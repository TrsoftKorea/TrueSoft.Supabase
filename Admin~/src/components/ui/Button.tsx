import type { ButtonHTMLAttributes } from 'react'
import { Link, type LinkProps } from 'react-router-dom'

/**
 * 공용 버튼. 테이블 좁은 칸에서 버튼 글자가 두 줄로 깨지는 버그(하루에 세 번 반복)가 여기 한 곳에서 막히면,
 * 페이지마다 whitespace-nowrap 을 깜빡할 일이 구조적으로 없어진다. 역할별 모양(입력·바꾸기·지우기)과
 * 버튼을 담은 칸의 규칙은 .claude/rules/console.md 「버튼」. 아이콘 하나짜리 버튼은 IconButton.
 */

// danger 는 평소엔 outline 과 같고 마우스를 올려야 빨갛다. dangerOutline 은 늘 빨개서 옆 버튼과 한눈에 갈린다.
// link 는 테두리 없는 파란 글자 — 글 사이의 "추가"·"적용 대상" 펼치기처럼 카드 안 글 흐름에 놓이는 가벼운 동작만 쓴다.
type Variant = 'primary' | 'outline' | 'danger' | 'dangerOutline' | 'link'
type Size = 'md' | 'compact' | 'sm'

const VARIANT_CLS: Record<Variant, string> = {
  primary: 'border border-transparent bg-brand text-white hover:bg-brand/90 disabled:opacity-50',
  outline: 'border border-neutral-300 text-neutral-600 bg-white hover:bg-neutral-50 disabled:opacity-50',
  danger: 'border border-neutral-300 text-neutral-600 bg-white hover:bg-red-50 hover:text-red-600 disabled:opacity-40',
  dangerOutline: 'border border-red-200 text-red-600 bg-white hover:bg-red-50 disabled:opacity-40',
  link: 'text-brand hover:underline disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline',
}

const SIZE_CLS: Record<Size, string> = {
  md: 'h-9 px-4 gap-1.5 text-sm rounded-md',
  compact: 'h-9 px-3 gap-1.5 text-sm rounded-md',
  sm: 'px-2 py-1 gap-1 text-xs rounded',
}

// 글자 버튼은 상자가 없어 높이·여백을 두지 않는다 — 글 줄 높이 그대로.
const LINK_SIZE_CLS: Record<Size, string> = {
  md: 'gap-1 text-sm',
  compact: 'gap-1 text-sm',
  sm: 'gap-1 text-xs',
}

function buttonCls(variant: Variant, size: Size, className: string) {
  const sizeCls = variant === 'link' ? LINK_SIZE_CLS[size] : SIZE_CLS[size]
  return `inline-flex items-center justify-center whitespace-nowrap ${sizeCls} ${VARIANT_CLS[variant]} ${className}`
}

export function Button({
  variant = 'outline',
  size = 'md',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button type="button" className={buttonCls(variant, size, className)} {...rest} />
}

/** 버튼 모양의 화면 이동 — 누르면 다른 화면으로 간다. 링크라서 새 탭으로 열기(가운데 누르기)도 된다. */
export function ButtonLink({
  variant = 'outline',
  size = 'md',
  className = '',
  ...rest
}: LinkProps & { variant?: Variant; size?: Size }) {
  return <Link className={buttonCls(variant, size, className)} {...rest} />
}

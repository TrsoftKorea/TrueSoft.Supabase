import type { ButtonHTMLAttributes } from 'react'
import { Link, type LinkProps } from 'react-router-dom'

/**
 * 공용 버튼. 테이블 좁은 칸에서 버튼 글자가 두 줄로 깨지는 버그(하루에 세 번 반복)가 여기 한 곳에서 막히면,
 * 페이지마다 whitespace-nowrap 을 깜빡할 일이 구조적으로 없어진다. 역할별 모양(입력·바꾸기·지우기)과
 * 버튼을 담은 칸의 규칙은 .claude/rules/console.md 「버튼」. 아이콘 하나짜리 버튼은 IconButton.
 */

// 역할마다 모양 하나(색은 src/theme.css 의 버튼 색):
//  primary 추가·입력·저장 — 진한 주 색. edit 바꾸기(연필) — 옅은 주 색. dangerOutline 지우기 — 옅은 빨강.
//  outline 그 밖의 보조(취소·새로고침·이동) — 밝은 화면은 흰 바탕+회색 테두리, 어두운 화면은 회색 바탕.
//  danger 는 평소엔 보조와 같고 마우스를 올려야 빨갛다.
// link 는 테두리 없는 파란 글자 — 글 사이의 "추가"·"적용 대상" 펼치기처럼 카드 안 글 흐름에 놓이는 가벼운 동작만 쓴다.
// 상자 버튼은 옅은 그림자로 회색 바탕 위에서도 떠 보이게 한다(2026-12-11 사용자 결정).
type Variant = 'primary' | 'edit' | 'outline' | 'danger' | 'dangerOutline' | 'link'
type Size = 'md' | 'compact' | 'sm'

const VARIANT_CLS: Record<Variant, string> = {
  primary: 'border border-transparent bg-brand text-white shadow-btn-primary hover:bg-brand/90 disabled:opacity-50',
  edit: 'border border-btn-edit-border bg-btn-edit text-btn-edit-text shadow-btn hover:bg-btn-edit-hover disabled:opacity-50',
  outline: 'border border-btn-plain-border bg-btn-plain text-btn-plain-text shadow-btn hover:bg-btn-plain-hover disabled:opacity-50',
  danger: 'border border-btn-plain-border bg-btn-plain text-btn-plain-text shadow-btn hover:border-btn-danger-border hover:bg-btn-danger hover:text-btn-danger-text disabled:opacity-40',
  dangerOutline: 'border border-btn-danger-border bg-btn-danger text-btn-danger-text shadow-btn hover:bg-btn-danger-hover disabled:opacity-40',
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

/** 버튼이 아닌 요소(파일 고르기 <label> 등)를 버튼과 같은 꼴로 — 화면에서 버튼 꼴을 손으로 짜지 않게. */
export function buttonClassName(variant: Variant = 'outline', size: Size = 'md'): string {
  return buttonCls(variant, size, '')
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

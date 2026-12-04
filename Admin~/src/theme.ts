/**
 * 코드에서 쓰는 색 — 값은 src/theme.css 에만 있고 여기는 그 변수를 가리킨다. 그래프·style 처럼 클래스를 못 쓰는 곳에서 쓴다.
 * SVG 에는 fill·stroke 속성이 아니라 style={{ fill }} 로 넣는다 — 속성 값은 var(…) 를 풀지 않는다.
 */
export const themeColor = (name: string, alpha?: number) =>
  alpha === undefined ? `rgb(var(--${name}))` : `rgb(var(--${name}) / ${alpha})`

export const BRAND = themeColor('brand')

/** 그래프 계열 색 — 순서대로 쓴다. 넘치면 처음부터 다시. */
export const CHART_COLORS = [1, 2, 3, 4, 5, 6].map((n) => themeColor(`chart-${n}`))
export const chartColor = (i: number) => CHART_COLORS[i % CHART_COLORS.length]

/** 그래프의 "나머지"·비교 계열 */
export const CHART_MUTED = themeColor('chart-muted')

// 색은 src/theme.css 의 변수에서 만든다 — 밝은/어두운 화면이 같은 클래스 이름을 쓰고 변수만 바뀐다.
const STEPS = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']
const themed = (family) =>
  Object.fromEntries(STEPS.map((s) => [s, `rgb(var(--${family}-${s}) / <alpha-value>)`]))

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      // 기본 글꼴 — 프리텐다드(글꼴 파일은 src/theme.css 가 불러온다). 받기 전·없는 글자는 기기 기본 글꼴로.
      fontFamily: {
        sans: [
          '"Pretendard Variable"', 'Pretendard', '-apple-system', 'BlinkMacSystemFont', 'system-ui', 'Roboto', '"Helvetica Neue"',
          '"Segoe UI"', '"Apple SD Gothic Neo"', '"Noto Sans KR"', '"Malgun Gothic"', '"Apple Color Emoji"', '"Segoe UI Emoji"',
          '"Segoe UI Symbol"', 'sans-serif',
        ],
      },
      colors: {
        neutral: themed('neutral'),
        red: themed('red'),
        amber: themed('amber'),
        emerald: themed('emerald'),
        green: themed('green'),
        blue: themed('blue'),
        // 값의 뜻은 src/theme.css 의 「공통 디자인 값」 주석에 있다.
        brand: 'rgb(var(--brand) / <alpha-value>)',
        night: 'rgb(var(--night) / <alpha-value>)',
        'brand-soft': 'rgb(var(--brand-soft) / <alpha-value>)',
        surface: 'rgb(var(--surface) / <alpha-value>)',
        // 버튼 역할 색 — bg-btn-edit · border-btn-edit-border 꼴로 쓴다. 공용 Button 만 쓴다.
        btn: Object.fromEntries(['plain', 'edit', 'danger'].flatMap((r) => [
          [r, `rgb(var(--btn-${r}-bg) / <alpha-value>)`],
          [`${r}-hover`, `rgb(var(--btn-${r}-bg-hover) / <alpha-value>)`],
          [`${r}-border`, `rgb(var(--btn-${r}-border) / <alpha-value>)`],
          [`${r}-text`, `rgb(var(--btn-${r}-text) / <alpha-value>)`],
        ])),
        chart: {
          1: 'rgb(var(--chart-1) / <alpha-value>)',
          2: 'rgb(var(--chart-2) / <alpha-value>)',
          3: 'rgb(var(--chart-3) / <alpha-value>)',
          4: 'rgb(var(--chart-4) / <alpha-value>)',
          5: 'rgb(var(--chart-5) / <alpha-value>)',
          6: 'rgb(var(--chart-6) / <alpha-value>)',
          muted: 'rgb(var(--chart-muted) / <alpha-value>)',
        },
      },
      // 버튼 그림자 — 값은 src/theme.css 의 --btn-shadow(밝은·어두운 화면이 다르다). 공용 Button 만 쓴다.
      boxShadow: {
        btn: 'var(--btn-shadow)',
        'btn-primary': 'var(--btn-shadow-primary)',
      },
      // 색을 안 적은 border·divide 의 기본색. Tailwind 기본(고정 회색)이면 어두운 화면에서 선만 밝게 튄다.
      borderColor: {
        DEFAULT: 'rgb(var(--neutral-200) / <alpha-value>)',
      },
    },
  },
  plugins: [],
}

import base from '../tailwind.config.js'

// 콘솔과 같은 색 체계(밝은/어두운 화면 변수)를 쓰고, 훑는 파일만 고객센터 페이지로 바꾼다.
// 약관 본문 부품(Markdown)은 콘솔 미리보기와 같은 파일을 쓰므로 함께 훑는다.
// 고객센터 웹은 휴대폰에서 읽는 창이라 본문이 콘솔(14px)보다 크다 — 그 크기를 이름으로 여기서만 정한다.
// 화면 코드는 text-[15px] 같은 임의값 대신 text-body·text-tiny 를 쓴다(check:ui).
export default {
  ...base,
  content: ['./support/index.html', './support/src/**/*.{ts,tsx}', './src/components/ui/Markdown.tsx'],
  theme: {
    ...base.theme,
    extend: {
      ...base.theme.extend,
      fontSize: {
        body: '15px',
        tiny: '11px',
      },
    },
  },
}

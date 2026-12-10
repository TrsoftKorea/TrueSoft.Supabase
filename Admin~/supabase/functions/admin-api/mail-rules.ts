// 우편 발송·예약에서 화면이 정해 주는 값 — 수령 기한 일수 범위와 「나중에 들어온 플레이어도 받기」를 켤 수 있는 조건.
// 콘솔 화면(src/pages/Mails.tsx)과 AI 연결(admin-api 의 mails.send·mails.createSchedule)이 이 파일 하나를 함께 쓴다.
// Deno 와 Vite 가 함께 읽으므로 다른 파일을 가져오지 않는다.

export const MAIL_EXPIRES_DAYS_MIN = 1
export const MAIL_EXPIRES_DAYS_MAX = 3650

export type MailSchedule = 'immediate' | 'scheduled' | 'repeat'

/** 받은 뒤 수령 기한 — 보내는 순간부터 일수만큼. */
export const mailExpiresAt = (days: number, nowMs: number = Date.now()) => new Date(nowMs + days * 86400000).toISOString()

/** 나중에 들어온 플레이어도 받기는 전체·서버 대상의 즉시·한 번 예약에만 — 지정 플레이어·반복 예약에는 뜻이 없다. */
export const openForNewApplies = (mode: string, schedule: MailSchedule) =>
  (mode === 'all' || mode === 'server') && schedule !== 'repeat'

/**
 * 필드 설명(데이터 필드·원격 설정 필드)의 입력 규칙 — 화면과 가짜 데이터가 함께 쓴다(가짜 데이터 검사가 따로 불러 쓰므로 아무것도 가져오지 않는다).
 * 글자 수 한도는 서버(install.sql)의 같은 값과 scripts/check-ui.mjs 가 대조한다.
 */

/** 데이터 필드 설명 — ts_admin_user_data_set_description · ts_admin_schema_stage(필드 추가)의 한도. */
export const DATA_FIELD_DESCRIPTION_MAX = 200

/** 원격 설정 필드 설명 — ts_admin_remote_config_set_field_meta 의 한도. */
export const REMOTE_FIELD_DESCRIPTION_MAX = 200

/**
 * 줄을 바꾸는 글자 — CR·LF 와 붙여넣기로 들어오는 줄 구분 문자(U+0085·U+2028·U+2029). 서버도 같은 글자를 거절한다.
 * 글자를 그대로 적으면 그 자체가 줄 끝이라 코드가 깨져, 글자 번호로 만든다.
 */
export const LINE_BREAK = new RegExp(`[${String.fromCharCode(0x0d, 0x0a, 0x85, 0x2028, 0x2029)}]`)

/** 한 줄·글자 수 검사. 문제가 없으면 null. */
export function descriptionProblem(d: string, max: number): string | null {
  const t = d.trim()
  if (LINE_BREAK.test(t)) return '설명은 한 줄로 적어 주세요.'
  if (t.length > max) return `설명은 ${max}자 이내로 적어 주세요.`
  return null
}

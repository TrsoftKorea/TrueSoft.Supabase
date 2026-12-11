// 데이터 필드·리더보드 필드를 추가·수정할 때 화면이 정해 주는 값 — null 허용·기본값 꼴·DB 타입.
// 콘솔 화면(src/pages/dataManagement·leaderboard 의 ColumnsTab)과 AI 연결(admin-api 의 dataFields.*·leaderboardFields.*)이
// 이 파일 하나를 함께 쓴다. 두 곳에 따로 적으면 한쪽만 고쳐져 AI 가 콘솔이 막는 값을 넣는다.
// Deno 와 Vite 가 함께 읽으므로 다른 파일을 가져오지 않는다.

export type FieldType =
  | 'string' | 'short' | 'int' | 'long'
  | 'float' | 'double' | 'decimal'
  | 'bool'
  | 'DateTimeOffset' | 'DateTime' | 'DateOnly' | 'TimeOnly'
  | 'JSON'

export type ScalarType = Exclude<FieldType, 'JSON'>

export const SCALAR_TYPES: ScalarType[] = [
  'string', 'short', 'int', 'long', 'float', 'double', 'decimal',
  'bool', 'DateTimeOffset', 'DateTime', 'DateOnly', 'TimeOnly',
]

export const TYPE_TO_PG: Record<FieldType, string> = {
  string: 'text', short: 'int2', int: 'int4', long: 'int8',
  float: 'float4', double: 'float8', decimal: 'numeric',
  bool: 'boolean',
  DateTimeOffset: 'timestamptz', DateTime: 'timestamp', DateOnly: 'date', TimeOnly: 'time',
  JSON: 'jsonb',
}

export const PG_TO_CSHARP: Partial<Record<string, FieldType>> = {
  text: 'string', 'character varying': 'string', varchar: 'string',
  int2: 'short', smallint: 'short',
  int4: 'int', integer: 'int',
  int8: 'long', bigint: 'long',
  float4: 'float', real: 'float',
  float8: 'double', 'double precision': 'double',
  numeric: 'decimal',
  boolean: 'bool', bool: 'bool',
  timestamptz: 'DateTimeOffset', 'timestamp with time zone': 'DateTimeOffset',
  timestamp: 'DateTime', 'timestamp without time zone': 'DateTime',
  date: 'DateOnly',
  time: 'TimeOnly', 'time without time zone': 'TimeOnly',
  jsonb: 'JSON', json: 'JSON',
}

/** DB 타입 이름 → 콘솔 타입. 자기 키만 본다 — DB 가 준 이름이 "constructor" 같은 글이어도 물려받은 값이 나오지 않게. */
export const pgToCsharp = (pg: string): FieldType | undefined => (Object.hasOwn(PG_TO_CSHARP, pg) ? PG_TO_CSHARP[pg] : undefined)

export const isIntegerType =(t: FieldType) => t === 'short' || t === 'int' || t === 'long'
export const isDecimalType =(t: FieldType) => t === 'float' || t === 'double' || t === 'decimal'
export const isDateTimeType = (t: FieldType) => t === 'DateTimeOffset' || t === 'DateTime'

/** 화면 입력값(글자)을 DB 기본값 글로. 비우면 글자 타입만 빈 글자, 나머지는 없음. */
export function toPgDefault(v: string, t: FieldType): string | null {
  if (!v) return t === 'string' ? "''" : null
  if (isDateTimeType(t) && v !== 'now()') return `'${v.replace('T', ' ')}'`
  if (t === 'DateOnly' && v !== 'CURRENT_DATE') return `'${v}'`
  if (t === 'TimeOnly') return `'${v}'`
  if (t === 'string') return `'${v.replace(/'/g, "''")}'`
  return v
}

const INT_RANGE: Partial<Record<FieldType, [bigint, bigint]>> = {
  short: [-32768n, 32767n],
  int: [-2147483648n, 2147483647n],
  long: [-9223372036854775808n, 9223372036854775807n],
}
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/
const validDate = (y: string, m: string, d: string) => {
  const t = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)))
  return t.getUTCFullYear() === Number(y) && t.getUTCMonth() === Number(m) - 1 && t.getUTCDate() === Number(d)
}
const validTime = (h: string, mi: string, s?: string) => Number(h) < 24 && Number(mi) < 60 && (s === undefined || Number(s) < 60)

/**
 * 기본값 입력 검사 — 콘솔 입력칸과 AI 연결이 같은 판정을 쓴다. 문제가 없으면 null, 있으면 화면에 보일 글.
 * 콘솔 입력칸이 받는 꼴만 통과시킨다: 참거짓 true·false, 정수는 그 타입 범위의 정수, 실수는 숫자,
 * 날짜·시각 "2026-01-01T09:00"(또는 now()), 날짜 "2026-01-01"(또는 CURRENT_DATE), 시각 "09:00".
 * 게시 때 DB 가 거절하는 값을 담으면 함께 대기 중인 다른 변경의 게시까지 막혀서, 담기 전에 거른다.
 */
export function defaultValueProblem(type: FieldType, value: string): string | null {
  const v = value.trim()
  if (type === 'JSON') return v ? '리스트·딕셔너리·JSON 필드는 기본값을 받지 않습니다.' : null
  if (type === 'string') return null
  if (!v) return '기본값이 필요합니다.'
  if (type === 'bool') return v === 'true' || v === 'false' ? null : '참거짓 필드의 기본값은 true 또는 false 입니다.'
  const range = INT_RANGE[type]
  if (range) {
    if (!/^-?\d+$/.test(v)) return '정수 필드의 기본값은 정수입니다.'
    const n = BigInt(v)
    return n < range[0] || n > range[1] ? `기본값이 ${type} 범위(${range[0]}~${range[1]})를 벗어났습니다.` : null
  }
  if (isDecimalType(type)) {
    if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v)) return '실수 필드의 기본값은 숫자입니다.'
    const n = Number(v)
    // double 은 JS 숫자와 같은 범위라 유한하면 된다. float(DB real)은 32비트로 줄인 값이 유한해야 한다 —
    // 3.4028235E+38 처럼 경계를 살짝 넘게 적은 값도 32비트로는 최댓값이 되어 DB 가 받는다.
    if (!Number.isFinite(n) || (type === 'float' && !Number.isFinite(Math.fround(n)))) return `기본값이 ${type} 범위를 벗어났습니다.`
    // 너무 작아 그 타입에서 0 이 되는 값(double 의 1e-400·float 의 1e-50)은 적은 값과 저장되는 값이 달라 거절한다.
    // decimal(DB numeric)은 자릿수 제한이 없어 그대로 저장되므로 보지 않는다.
    if (type === 'decimal') return null
    const nonZeroWritten = /[1-9]/.test(v.split(/[eE]/)[0]!)
    if (nonZeroWritten && (type === 'float' ? Math.fround(n) : n) === 0) return `기본값이 ${type} 에서 0 이 되는 너무 작은 값입니다.`
    return null
  }
  if (isDateTimeType(type)) {
    if (v === 'now()') return null
    const m = DATETIME_RE.exec(v)
    return m && validDate(m[1]!, m[2]!, m[3]!) && validTime(m[4]!, m[5]!, m[6]) ? null : '날짜·시각 필드의 기본값은 "2026-01-01T09:00" 꼴이거나 now() 입니다.'
  }
  if (type === 'DateOnly') {
    if (v === 'CURRENT_DATE') return null
    const m = DATE_RE.exec(v)
    return m && validDate(m[1]!, m[2]!, m[3]!) ? null : '날짜 필드의 기본값은 "2026-01-01" 꼴이거나 CURRENT_DATE 입니다.'
  }
  if (type === 'TimeOnly') {
    const m = TIME_RE.exec(v)
    return m && validTime(m[1]!, m[2]!, m[3]) ? null : '시각 필드의 기본값은 "09:00" 꼴입니다.'
  }
  return null
}

/** 리스트·딕셔너리 타입 글(AutoList<int> 등)인지 — 꼴 검사는 서버(ts_schema_field_type_norm)가 한다. */
export const isCollectionType = (t: string) => /^\s*Auto(List|List2D|Dict|Dict2D)\s*</.test(t)

/** 필드 추가 — null 허용은 타입으로 고정(JSON=허용, 그 밖=비허용), JSON 은 기본값을 받지 않는다. */
export function addFieldParams(name: string, type: FieldType, defaultValue: string, extra: { fieldType?: string | null; description?: string } = {}) {
  const isJson = type === 'JSON'
  return {
    colname: name,
    coltype: TYPE_TO_PG[type],
    nullable: isJson,
    default_sql: isJson ? null : toPgDefault(defaultValue, type),
    ...(isJson && extra.fieldType ? { field_type: extra.fieldType } : {}),
    ...(extra.description ? { description: extra.description } : {}),
  }
}

/**
 * 필드 수정 — 타입은 못 바꾸고 기본값(스칼라)·리스트·딕셔너리 타입(JSON)만. JSON 은 기본값을 고치지 않으니 지금 값을 그대로 둔다
 * (null 로 보내면 게시할 때 기존 기본값이 조용히 사라진다). fieldType 은 바꿀 때만 넣는다 — 키가 없으면 서버가 그대로 둔다.
 */
export function updateFieldParams(name: string, type: FieldType, currentDefaultSql: string | null, defaultValue: string, fieldType?: string | null) {
  const isJson = type === 'JSON'
  return {
    colname: name,
    nullable: isJson,
    default_sql: isJson ? currentDefaultSql : toPgDefault(defaultValue, type),
    ...(isJson && fieldType !== undefined ? { field_type: fieldType } : {}),
  }
}

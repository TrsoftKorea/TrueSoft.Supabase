/**
 * 서버·AI·주소창에서 온 값으로 이름표 표(일반 객체)를 찾는다 — 자기 키만 본다.
 * `TABLE[value]` 로 찾으면 value 가 "__proto__"·"constructor" 일 때 물려받은 객체·함수가 돌아와
 * 화면이 통째로 깨진다(객체는 글자로 그릴 수 없다). 화면 코드가 정한 값(버튼 종류 등)으로 찾을 때는 그대로 써도 된다.
 */
export function own<V>(table: Readonly<Record<string, V>>, key: string | number | null | undefined): V | undefined {
  if (key === null || key === undefined) return undefined
  const k = String(key)
  return Object.hasOwn(table, k) ? table[k] : undefined
}

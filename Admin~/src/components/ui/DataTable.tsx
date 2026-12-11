import { Fragment, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight } from 'lucide-react'
import { TableStatusRow } from './TableStatusRow'
import { CardHeader, WhiteCard } from './Card'
import { Button } from './Button'

/**
 * 칸 종류. 종류가 폭·정렬·줄바꿈을 정한다 — 화면마다 칸 폭을 손으로 박으면 내용이 길어질 때 두 줄로 깨지거나
 * (2026-11-10 이름 "이주/형"), 내용이 짧을 때 칸 사이가 휑하게 벌어진다.
 *  - name     이름·닉네임·이메일·상품 이름. 줄바꿈 없이 내용 길이만큼.
 *  - mono     계정 ID·주문번호처럼 글자 하나하나가 중요한 값. 고정폭 글꼴, 줄바꿈 없음. 이메일은 name(고정폭은 폭을 더 먹는다).
 *  - datetime 날짜·시각. 자릿수가 맞게 고정폭 숫자, 줄바꿈 없음.
 *  - number   개수·금액. 오른쪽 정렬, 고정폭 숫자(자릿수가 위아래로 맞는다), 줄바꿈 없음.
 *  - status   상태 글자(StatusText). 줄바꿈 없음.
 *  - text     제목·메모처럼 길이를 모르는 글. 남는 폭을 이 칸이 가져가고(최소 16rem), 넘치면 "…"로 줄이고 올리면 전체가 보인다.
 *  - actions  버튼. 오른쪽 끝, 줄바꿈 없음.
 * 표는 혼자 쓰지 말고 TableCard 에 담는다 — text 칸이 없는 표는 카드째 내용 폭으로 줄어야 오른쪽이 비지 않는다.
 */
export type ColumnKind = 'name' | 'mono' | 'datetime' | 'number' | 'status' | 'text' | 'actions'

export type Column<T> = {
  key: string
  header: ReactNode
  kind: ColumnKind
  cell: (row: T) => ReactNode
  /** text 칸에서 "…"로 잘렸을 때 마우스를 올리면 보일 전체 글. cell 이 글자 하나면 생략해도 그 글이 보인다. */
  full?: (row: T) => string
  /** 값에 따라 칸 바탕이 달라지는 표(리텐션 색 지도 등)만 쓴다. 폭·정렬은 여전히 kind 가 정한다. */
  cellStyle?: (row: T) => CSSProperties | undefined
  /** 칸에 마우스를 올리면 보일 글(text 칸이 아닌 칸용 — text 칸은 full). */
  cellTitle?: (row: T) => string | undefined
  /**
   * 휴대폰 카드에서 맨 위 제목으로 쓸 칸 — 그 줄이 "무엇"인지 보이는 칸(쿠폰 제목·설정 키 등).
   * 안 정하면 "플레이어" 칸, 없으면 첫 이름(name) 칸이 제목이 된다.
   */
  cardTitle?: boolean
  /**
   * 머리 칸을 눌러 이 값으로 정렬한다(시각 칸). 날짜·시각 글자나 숫자를 준다 — 비면 방향과 상관없이 맨 뒤.
   * 서버가 쪽을 나눠 주는 표는 이 쪽만 정렬하면 뜻이 틀어지므로 표의 `sort`(서버 정렬)로 넘긴다.
   */
  sortValue?: (row: T) => string | number | null | undefined
}

export type SortDir = 'asc' | 'desc'
export type TableSort = { key: string; dir: SortDir }

const sortNum = (v: string | number | null | undefined): number | string | null => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return v
  const t = Date.parse(v)
  return Number.isNaN(t) ? v : t
}

/** 정렬 값으로 줄을 줄 세운다. 화면에서 쪽을 나누는 표는 자르기 전에 이걸로 정렬한다. */
export function sortRows<T>(rows: T[], columns: Column<T>[], sort: TableSort | null): T[] {
  const col = sort && columns.find((c) => c.key === sort.key && c.sortValue)
  if (!sort || !col?.sortValue) return rows
  const get = col.sortValue
  const sign = sort.dir === 'asc' ? 1 : -1
  return rows
    .map((r, i) => ({ r, i, v: sortNum(get(r)) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === null ? (b.v === null ? a.i - b.i : 1) : -1
      const d = a.v < b.v ? -1 : a.v > b.v ? 1 : 0
      return d === 0 ? a.i - b.i : d * sign
    })
    .map((x) => x.r)
}

/** 같은 칸을 누를 때마다 늦은 시각 먼저 → 이른 시각 먼저 → 원래 순서(null). 다른 칸을 누르면 그 칸 늦은 시각 먼저. */
export const nextSort = (cur: TableSort | null, key: string): TableSort | null =>
  cur?.key !== key ? { key, dir: 'desc' } : cur.dir === 'desc' ? { key, dir: 'asc' } : null

// 지난 시각(가입·결제)과 다가올 시각(해제·마감·다음 발송)이 함께 쓰므로 「최신·오래된」이 아니라 시각의 앞뒤로 말한다.
const SORT_TITLE: Record<SortDir | 'none', string> = {
  desc: '늦은 시각 먼저 — 누르면 이른 시각 먼저',
  asc: '이른 시각 먼저 — 누르면 원래 순서',
  none: '정렬 안 함 — 누르면 늦은 시각 먼저',
}

/** 표 머리 칸은 글자 꼴 그대로, 휴대폰 카드 위에서는 공용 버튼 꼴(button). */
function SortHeader({ label, dir, onClick, button = false }: { label: ReactNode; dir: SortDir | null; onClick: () => void; button?: boolean }) {
  const Icon = dir === 'desc' ? ArrowDown : dir === 'asc' ? ArrowUp : ArrowUpDown
  const icon = <Icon className={`h-3.5 w-3.5 ${dir ? 'text-brand' : button ? 'text-neutral-400' : 'text-neutral-300'}`} aria-hidden />
  const title = SORT_TITLE[dir ?? 'none']
  if (button) {
    return <Button variant="outline" size="compact" onClick={onClick} title={title} aria-pressed={dir !== null}>{label}{icon}</Button>
  }
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap hover:text-neutral-800 ${dir ? 'text-neutral-800' : ''}`}
    >
      {label}
      {icon}
    </button>
  )
}

const HEAD: Record<ColumnKind, string> = {
  name: 'text-left',
  mono: 'text-left',
  datetime: 'text-left',
  number: 'text-right',
  status: 'text-left',
  // 최소 폭은 머리 칸에 둔다(안쪽 글 상자에 두면 무시된다) — 창이 좁으면 이 칸이 "…"만 남기 전에 표가 옆으로 밀린다.
  text: 'text-left w-full min-w-48',
  actions: 'text-right',
}

const CELL: Record<ColumnKind, string> = {
  name: 'whitespace-nowrap text-neutral-900',
  mono: 'whitespace-nowrap font-mono text-[13px] text-neutral-700',
  datetime: 'whitespace-nowrap tabular-nums text-neutral-600',
  number: 'whitespace-nowrap text-right tabular-nums text-neutral-900',
  status: 'whitespace-nowrap',
  // max-w-0 + w-full: 남는 폭을 다 가져가되 내용 길이로 표를 밀어내지 않는다 — 그래야 안쪽 truncate 가 먹는다.
  text: 'w-full max-w-0 text-neutral-900',
  actions: 'whitespace-nowrap text-right',
}

// 좁은 화면(카드 목록)에서 값의 꼴. 표에서처럼 한 줄로 고집하지 않는다 — 카드 폭이 좁아 긴 이메일·ID 는 접혀야 한다.
const CARD_VALUE: Record<Exclude<ColumnKind, 'text'>, string> = {
  actions: '',
  name: 'break-words text-neutral-900',
  mono: 'break-all font-mono text-[13px] text-neutral-700',
  datetime: 'whitespace-nowrap tabular-nums text-neutral-600',
  number: 'whitespace-nowrap tabular-nums text-neutral-900',
  status: '',
}

// 표를 카드 목록으로 바꾸는 폭 — Tailwind 의 sm(640px) 아래.
const NARROW = '(max-width: 639px)'
const subscribeNarrow = (cb: () => void) => {
  const m = window.matchMedia(NARROW)
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}
const isNarrow = () => window.matchMedia(NARROW).matches

const isEmpty = (v: ReactNode) => v === null || v === undefined || v === '' || v === false

/** 빈 값 표시는 하나로 — 회색 "-". */
export const EMPTY_MARK = <span className="text-neutral-400">-</span>

export type DataTableProps<T> = {
  columns: Column<T>[]
  rows: T[]
  /** 줄마다 다른 값. 겹칠 수 있는 목록은 두 번째 인자(줄 번호)를 섞는다. */
  rowKey: (row: T, index: number) => string
  loading?: boolean
  failed?: boolean
  emptyText?: string
  /** 줄을 누르면 할 일(상세로 가기 등). expand 와 함께 주면 expand 가 이긴다. */
  onRowClick?: (row: T) => void
  /** 줄을 누르면 그 아래로 펼칠 내용. null 이면 그 줄은 펼칠 것이 없다(화살표도 안 보인다). 한 번에 한 줄만 펼친다. */
  expand?: (row: T) => ReactNode
  /**
   * text 칸이 없어도 전체 폭으로 편다 — 위에 검색 칸이 있는 목록용(검색 칸과 폭이 같고, 화면끼리 같은 꼴이 된다).
   * 남는 폭은 칸마다 고루 나누지 않고 버튼 앞 마지막 칸이 받는다 — 나누면 짧은 계정 ID 칸까지 휑하게 넓어진다.
   */
  wide?: boolean
  /** 표 높이 상한(예: 'max-h-96'). 넘치면 표 안에서 스크롤되고 머리 줄은 위에 붙어 있다. */
  maxHeight?: string
  /** 줄 꾸밈 — 선택한 줄·지운 줄처럼 상태를 줄 전체로 보일 때. */
  rowClassName?: (row: T) => string | undefined
  /** 줄에 붙일 속성 — 끌어서 순서 바꾸기처럼 줄 단위 이벤트가 필요할 때. className 은 rowClassName, 누르기는 onRowClick 으로(여기 넣으면 덮인다). */
  rowProps?: (row: T, index: number) => HTMLAttributes<HTMLTableRowElement>
  /**
   * 좁은 화면(휴대폰)에서 줄마다 카드로 보일지. 기본은 켬 — 옆으로 밀어 보는 표가 휴대폰에서 불편했다(2026-11-13 사용자 요청).
   * 칸을 나란히 봐야 뜻이 통하는 표(색 지도 cellStyle)와 줄을 끌어 옮기는 표(rowProps)는 저절로 표로 남는다.
   */
  cards?: boolean
  /** 줄을 골라 한꺼번에 처리하는 표 — 맨 앞에 고르기 칸이 붙고 머리 칸은 이 쪽의 고를 수 있는 줄 전체를 고른다. 고른 줄은 rowKey 로 센다. */
  select?: RowSelect<T>
  /**
   * 정렬을 밖에서 쥘 때 — 서버가 정렬해 주는 표(쪽 넘김)나 화면에서 쪽을 나누는 표. 주면 표는 줄을 다시 세우지 않고
   * 화살표만 보이고 누르면 onSortChange 를 부른다. 안 주면 표가 받은 줄을 sortValue 로 스스로 정렬한다.
   */
  sort?: { value: TableSort | null; onChange: (next: TableSort | null) => void }
}

export type RowSelect<T> = {
  picked: ReadonlySet<string>
  onChange: (next: Set<string>) => void
  /** 고를 수 없는 줄은 칸이 흐리게 막힌다. */
  can?: (row: T) => boolean
  /** 막힌 칸에 마우스를 올리면 보일 글. */
  blockedTitle?: string
}

function SelectBox({ checked, disabled, title, onToggle, indeterminate = false, label }: {
  checked: boolean; disabled?: boolean; title?: string | undefined; onToggle: () => void; indeterminate?: boolean; label: string
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      title={title}
      checked={checked}
      disabled={disabled}
      ref={(el) => { if (el) el.indeterminate = indeterminate }}
      onChange={onToggle}
      onClick={(e) => e.stopPropagation()}
      className="h-4 w-4 align-middle accent-brand disabled:opacity-30"
    />
  )
}

function selectHelpers<T>(select: RowSelect<T> | undefined, rows: T[], rowKey: DataTableProps<T>['rowKey']) {
  if (!select) return null
  const can = (r: T) => select.can?.(r) ?? true
  const keys = rows.map((r, i) => (can(r) ? rowKey(r, i) : null)).filter((k): k is string => k !== null)
  const pickedHere = keys.filter((k) => select.picked.has(k)).length
  const toggle = (k: string) => {
    const next = new Set(select.picked)
    if (next.has(k)) next.delete(k); else next.add(k)
    select.onChange(next)
  }
  const toggleAll = () => {
    const next = new Set(select.picked)
    if (pickedHere === keys.length) keys.forEach((k) => next.delete(k)); else keys.forEach((k) => next.add(k))
    select.onChange(next)
  }
  const box = (r: T, i: number) => {
    const k = rowKey(r, i)
    const ok = can(r)
    return <SelectBox label="고르기" checked={ok && select.picked.has(k)} disabled={!ok} title={ok ? undefined : select.blockedTitle} onToggle={() => toggle(k)} />
  }
  const allBox = (
    <SelectBox label="이 페이지 전체 고르기" checked={keys.length > 0 && pickedHere === keys.length} indeterminate={pickedHere > 0 && pickedHere < keys.length}
      disabled={keys.length === 0} onToggle={toggleAll} />
  )
  return { box, allBox, isPicked: (r: T, i: number) => select.picked.has(rowKey(r, i)) }
}

/** text 칸이 없는 wide 표에서 남는 폭을 받을 칸 — 버튼 칸을 뺀 마지막 칸. */
function stretchKey<T>(columns: Column<T>[], wide: boolean): string | null {
  if (!wide || columns.some((c) => c.kind === 'text')) return null
  return [...columns].reverse().find((c) => c.kind !== 'actions')?.key ?? null
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  failed = false,
  emptyText,
  onRowClick,
  expand,
  wide = false,
  maxHeight,
  rowClassName,
  rowProps,
  cards = true,
  select,
  sort,
}: DataTableProps<T>) {
  const [ownSort, setOwnSort] = useState<TableSort | null>(null)
  const curSort = sort ? sort.value : ownSort
  const clickSort = (key: string) => (sort ? sort.onChange(nextSort(sort.value, key)) : setOwnSort(nextSort(ownSort, key)))
  const sortable = columns.filter((c) => c.sortValue)
  const sortHead = (c: Column<T>, button = false) => (c.sortValue
    ? <SortHeader label={c.header} dir={curSort?.key === c.key ? curSort.dir : null} onClick={() => clickSort(c.key)} button={button} />
    : c.header)
  rows = useMemo(() => (sort ? rows : sortRows(rows, columns, ownSort)), [sort, rows, columns, ownSort])
  const fill = wide || columns.some((c) => c.kind === 'text')
  const stretch = stretchKey(columns, wide)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false)
  const canCard = cards && !rowProps && !columns.some((c) => c.cellStyle)
  // 휴대폰 폭이 아니어도 표가 자리보다 넓으면 좌우로 밀지 않고 카드로 바꾼다. 바꿀 때의 표 폭을 기억해
  // 자리가 그만큼 넓어지면 다시 표로 돌아간다.
  const boxRef = useRef<HTMLDivElement>(null)
  const [needWidth, setNeedWidth] = useState(0)
  const asCards = canCard && (narrow || needWidth > 0)
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!canCard || narrow || !box) return
    const check = () => {
      if (needWidth > 0) {
        if (box.clientWidth >= needWidth) setNeedWidth(0)
        return
      }
      const scroller = box.firstElementChild as HTMLElement | null
      // 돌아갈 기준은 바깥 상자 폭으로 적는다 — 높이 제한 표는 스크롤 막대 자리(scrollbar-gutter)만큼 안쪽이 좁아,
      // 표 폭만 적으면 카드↔표를 끝없이 오간다.
      if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) setNeedWidth(scroller.scrollWidth + (box.clientWidth - scroller.clientWidth))
    }
    // 목록이 바뀐 직후엔 바로 잰다 — 크기 감시는 화면이 그려질 때만 알려 줘 늦을 수 있다.
    check()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(check)
    ro.observe(box)
    if (tableRef.current) ro.observe(tableRef.current)
    return () => ro.disconnect()
  }, [canCard, narrow, needWidth, rows, loading])

  // 내용 폭 표는 한 번 넓어지면 줄지 않는다 — 쪽을 넘기거나 다시 불러올 때마다 이름 길이에 따라 카드 폭이
  // 흔들리지 않게(2026-11-10 실측: 이름 하나가 길어지자 942→982px). 화면을 다시 열면 처음부터 잰다.
  useLayoutEffect(() => {
    const t = tableRef.current
    if (fill || !t || typeof ResizeObserver === 'undefined') return
    let widest = 0
    const ro = new ResizeObserver(() => {
      const w = Math.ceil(t.getBoundingClientRect().width)
      if (w > widest) {
        widest = w
        t.style.minWidth = `max(100%, ${w}px)`
      }
    })
    ro.observe(t)
    return () => ro.disconnect()
  }, [fill, asCards])

  const sel = selectHelpers(select, rows, rowKey)
  const span = columns.length + (expand ? 1 : 0) + (sel ? 1 : 0)
  if (asCards) {
    return (
      <div ref={boxRef} className="min-w-0">
        {/* 정렬이 걸려 있으면 1건이어도 보인다 — 서버 정렬로 한 쪽에 1건만 남아도 풀 수 있게. */}
        {sortable.length > 0 && (rows.length > 1 || curSort !== null) && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-neutral-100 px-4 py-2">
            {sortable.map((c) => <Fragment key={c.key}>{sortHead(c, true)}</Fragment>)}
          </div>
        )}
        <CardList
          columns={columns} rows={rows} rowKey={rowKey} loading={loading} failed={failed} emptyText={emptyText}
          onRowClick={onRowClick} expand={expand} maxHeight={maxHeight} rowClassName={rowClassName}
          openKey={openKey} setOpenKey={setOpenKey} sel={sel}
        />
      </div>
    )
  }
  return (
    <div ref={boxRef} className="min-w-0">
    {/* 세로 스크롤바 자리를 미리 비워 둔다 — 안 그러면 목록이 다 온 뒤 생긴 스크롤바만큼 폭이 줄어,
        그 전에 잰 표 폭(위 minWidth)이 넘쳐 좌우 스크롤이 생긴다. */}
    <div className={maxHeight ? `overflow-auto [scrollbar-gutter:stable] ${maxHeight}` : 'overflow-x-auto'}>
      <table ref={tableRef} className={`min-w-full text-sm ${stretch ? 'w-full' : ''}`}>
        <thead className={`bg-neutral-50 text-xs text-neutral-500 ${maxHeight ? 'sticky top-0 z-10' : ''}`}>
          <tr>
            {sel && <th className="w-8 pl-4 pr-0">{sel.allBox}</th>}
            {expand && <th className="w-8 pl-3 pr-0" aria-label="펼치기" />}
            {columns.map((c) => (
              <th key={c.key} className={`px-4 py-2.5 font-medium whitespace-nowrap ${HEAD[c.kind]} ${c.key === stretch ? 'w-full' : ''}`} aria-sort={curSort?.key === c.key ? (curSort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>{sortHead(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading || failed || rows.length === 0 ? (
            <TableStatusRow loading={loading} empty={rows.length === 0} failed={failed} colSpan={span} {...(emptyText !== undefined ? { emptyText } : {})} />
          ) : rows.map((r, i) => {
            const key = rowKey(r, i)
            const detail = expand ? expand(r) : null
            const canOpen = !isEmpty(detail)
            const open = canOpen && openKey === key
            const click = canOpen ? () => setOpenKey(open ? null : key) : onRowClick && !expand ? () => onRowClick(r) : undefined
            return (
              <Fragment key={key}>
                <tr
                  {...rowProps?.(r, i)}
                  onClick={click}
                  className={`border-t border-neutral-100 ${click ? 'cursor-pointer hover:bg-neutral-50' : ''} ${sel?.isPicked(r, i) ? 'bg-brand-soft' : ''} ${rowClassName?.(r) ?? ''}`}
                >
                  {sel && <td className="w-8 pl-4 pr-0" onClick={(e) => e.stopPropagation()}>{sel.box(r, i)}</td>}
                  {expand && (
                    <td className="w-8 pl-3 pr-0 text-neutral-400">
                      {canOpen && (open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />)}
                    </td>
                  )}
                  {columns.map((c) => {
                    const v = c.cell(r)
                    return (
                      <td
                        key={c.key}
                        className={`px-4 py-2.5 ${CELL[c.kind]}`}
                        style={c.cellStyle?.(r)}
                        title={c.cellTitle?.(r)}
                        // 버튼 칸은 버튼 사이·옆 여백을 눌러도 줄이 눌린 것으로 치지 않는다(줄 고르기·펼치기).
                        onClick={c.kind === 'actions' ? (e) => e.stopPropagation() : undefined}
                      >
                        {isEmpty(v) ? EMPTY_MARK : c.kind === 'text'
                          ? <div className="truncate" title={c.full ? c.full(r) : typeof v === 'string' ? v : undefined}>{v}</div>
                          : v}
                      </td>
                    )
                  })}
                </tr>
                {open && (
                  <tr className="bg-neutral-50">
                    <td colSpan={span} className="px-4 py-3 pl-11 text-sm">{detail}</td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
    </div>
  )
}

/**
 * 좁은 화면의 표 — 줄 하나가 카드 한 장이고, 칸은 "이름 · 값"으로 위아래로 쌓인다.
 * 긴 글(text) 칸은 이름 아래 한 줄을 다 쓰고, 버튼(actions) 칸은 이름 없이 카드 맨 아래 오른쪽에 둔다.
 * 머리 줄이 빈 칸(고르기 단추 등)은 이름 없이 값만 오른쪽에.
 */
function CardList<T>({
  columns, rows, rowKey, loading, failed, emptyText, onRowClick, expand, maxHeight, rowClassName, openKey, setOpenKey, sel,
}: Pick<DataTableProps<T>, 'columns' | 'rows' | 'rowKey'> & {
  onRowClick: DataTableProps<T>['onRowClick'] | undefined
  expand: DataTableProps<T>['expand'] | undefined
  maxHeight: string | undefined
  rowClassName: DataTableProps<T>['rowClassName'] | undefined
  emptyText: string | undefined
  loading: boolean
  failed: boolean
  openKey: string | null
  setOpenKey: (k: string | null) => void
  sel: ReturnType<typeof selectHelpers<T>>
}) {
  // 카드 첫 줄: 첫 이름 칸(무엇의 줄인지)을 제목처럼, 표의 맨 앞이 시각이면(정렬 기준) 그 오른쪽에 작게 — 둘 다 칸 이름 없이.
  const title = columns.find((c) => c.cardTitle)
    ?? columns.find((c) => c.header === '플레이어')
    ?? columns.find((c) => c.kind === 'name' && !isEmpty(c.header))
    ?? (columns[0]?.kind === 'datetime' ? columns[0] : undefined)
  const when = title && title !== columns[0] && columns[0]?.kind === 'datetime' ? columns[0] : undefined
  const fields = columns.filter((c) => c.kind !== 'actions' && c !== title && c !== when)
  const actions = columns.filter((c) => c.kind === 'actions')
  return (
    <div className={`border-t border-neutral-100 text-sm ${maxHeight ? `overflow-y-auto ${maxHeight}` : ''}`}>
      {loading || failed || rows.length === 0 ? (
        <TableStatusRow block loading={loading} empty={rows.length === 0} failed={failed} colSpan={1} {...(emptyText !== undefined ? { emptyText } : {})} />
      ) : rows.map((r, i) => {
        const key = rowKey(r, i)
        const detail = expand ? expand(r) : null
        const canOpen = !isEmpty(detail)
        const open = canOpen && openKey === key
        const click = canOpen ? () => setOpenKey(open ? null : key) : onRowClick && !expand ? () => onRowClick(r) : undefined
        const buttons = actions.map((c) => c.cell(r)).filter((v) => !isEmpty(v))
        return (
          <div key={key} className={`border-b border-neutral-100 last:border-b-0 ${sel?.isPicked(r, i) ? 'bg-brand-soft' : ''} ${rowClassName?.(r) ?? ''}`}>
            <div onClick={click} className={`flex gap-2 px-4 py-3 ${click ? 'cursor-pointer active:bg-neutral-50' : ''}`}>
              {sel && <span className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>{sel.box(r, i)}</span>}
              <dl className="min-w-0 flex-1 space-y-1">
                {title && (() => {
                  const t = title.cell(r)
                  const w = when?.cell(r)
                  return (
                    <div className="flex items-baseline justify-between gap-3 pb-0.5">
                      <dd className={`min-w-0 font-medium text-neutral-900 ${title.kind === 'mono' ? 'break-all font-mono' : 'break-words'}`}>{isEmpty(t) ? EMPTY_MARK : t}</dd>
                      {when && <dd className="shrink-0 whitespace-nowrap text-xs tabular-nums text-neutral-500">{isEmpty(w) ? EMPTY_MARK : w}</dd>}
                    </div>
                  )
                })()}
                {fields.map((c) => {
                  const v = c.cell(r)
                  const value = isEmpty(v) ? EMPTY_MARK : v
                  const label = isEmpty(c.header) ? null : <dt className="shrink-0 text-xs text-neutral-500">{c.header}</dt>
                  if (c.kind === 'text') {
                    return (
                      <div key={c.key}>
                        {label}
                        <dd className="mt-0.5 break-words text-neutral-900" title={c.full?.(r)}>{value}</dd>
                      </div>
                    )
                  }
                  return (
                    <div key={c.key} className="flex items-baseline justify-between gap-3" title={c.cellTitle?.(r)}>
                      {label}
                      <dd className={`min-w-0 text-right ${label ? '' : 'ml-auto'} ${CARD_VALUE[c.kind]}`}>{value}</dd>
                    </div>
                  )
                })}
              </dl>
              {expand && (
                <span className="mt-0.5 w-4 shrink-0 text-neutral-400">
                  {canOpen && (open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />)}
                </span>
              )}
            </div>
            {buttons.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5 px-4 pb-3 -mt-1">
                {buttons.map((b, bi) => <Fragment key={bi}>{b}</Fragment>)}
              </div>
            )}
            {open && <div className="bg-neutral-50 px-4 py-3">{detail}</div>}
          </div>
        )
      })}
    </div>
  )
}

/**
 * 표 하나를 담는 카드. 제목·버튼(위)과 쪽 넘김(footer, 아래)을 함께 둔다.
 * 카드는 늘 전체 폭이다 — 탭줄·머리줄과 좌우 끝이 같아야 한다(2026-11-25 사용자 지적: 내용 폭으로 줄어든
 * 카드가 화면마다 끝이 달라 좁아 보였다). text 칸이 없는 표는 남는 폭을 버튼 앞 마지막 칸이 받는다(wide).
 */
export function TableCard<T>({
  title,
  description,
  actions,
  footer,
  ...table
}: DataTableProps<T> & { title?: ReactNode; description?: ReactNode; actions?: ReactNode; footer?: ReactNode }) {
  return (
    <WhiteCard className="overflow-hidden">
      {(title || actions) && (
        <div className="p-5 pb-3">
          <CardHeader title={title} description={description} actions={actions} />
        </div>
      )}
      <DataTable {...table} wide />
      {footer}
    </WhiteCard>
  )
}

/** 위아래로 쌓인 표 카드 묶음 — 카드마다 전체 폭이라 간격만 맞춘다. */
export function CardStack({ children }: { children: ReactNode }) {
  return <div className="flex w-full flex-col gap-4">{children}</div>
}

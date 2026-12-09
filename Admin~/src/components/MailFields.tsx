import { Select } from '../components/ui/Select'
import { FormField } from './ui/FormField'
import { Plus, X } from 'lucide-react'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { areaCls, inputCls } from './ui/Input'
import { BrokenItemNote } from './ItemGrantNote'
import { itemOptionLabel, type CatalogItem } from '../lib/gameItems'
import { langLabel, pickableLangs } from '../lib/languages'

/**
 * 우편 내용 입력 — 우편 발송과 결제 상품(결제하면 넣는 우편)이 같이 쓴다. 다국어 메시지와 보상 아이템 두 묶음.
 * 값은 부르는 화면이 들고 있고, 여기는 그리고 바꾼 목록을 돌려준다.
 */
export type ItemRow = { key: string; count: number }
export type LangRow = { lang: string; title: string; content: string }
export type Localized = Record<string, { title: string; content: string }>

export function toLocalized(rows: LangRow[]): Localized | null {
  const o: Localized = {}
  for (const r of rows) { const l = r.lang.trim(); if (l) o[l] = { title: r.title, content: r.content } }
  return Object.keys(o).length > 0 ? o : null
}

export function fromLocalized(l: Localized | null | undefined): LangRow[] {
  return Object.entries(l ?? {}).map(([lang, v]) => ({ lang, title: v?.title ?? '', content: v?.content ?? '' }))
}

/** 다국어 줄이 쓸 수 있는 상태인지 — 빈 줄·같은 언어 두 번이면 막는다. */
export function langRowsCheck(rows: LangRow[]) {
  const filled = rows.every((r) => r.lang.trim() !== '' && (r.title.trim() !== '' || r.content.trim() !== ''))
  const dup = rows.some((r, i) => r.lang.trim() !== '' && rows.some((x, j) => j < i && x.lang.trim() === r.lang.trim()))
  return { filled, dup, ok: filled && !dup }
}

export function LangRowsField({ rows, onChange, defaultLang }: { rows: LangRow[]; onChange: (rows: LangRow[]) => void; defaultLang: string | null }) {
  const set = (i: number, patch: Partial<LangRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const canAdd = pickableLangs(defaultLang, rows.map((r) => r.lang)).length > 0
  const { filled, dup } = langRowsCheck(rows)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between pt-1">
        <span className="text-xs font-medium text-neutral-500">다국어 메시지</span>
        <Button variant="link" size="sm" disabled={!canAdd}
          onClick={() => onChange([...rows, { lang: pickableLangs(defaultLang, rows.map((r) => r.lang))[0] ?? '', title: '', content: '' }])}>
          <Plus className="w-3 h-3" />언어 추가
        </Button>
      </div>
      {rows.length === 0 && <p className="text-xs text-neutral-400">추가한 언어를 쓰는 플레이어에게는 이 제목·본문이 보입니다. 나머지 플레이어에게는 위의 제목·본문이 보입니다.</p>}
      {rows.map((r, i) => (
        <div key={i} className="border border-neutral-200 rounded-md p-2.5 space-y-2 bg-neutral-50/50">
          <div className="flex items-center gap-2">
            <div className="w-28"><Select value={r.lang} onChange={(v) => set(i, { lang: v })} className="w-full">
              {pickableLangs(defaultLang, rows.filter((_, j) => j !== i).map((x) => x.lang), r.lang)
                .map((l) => (<option key={l} value={l}>{langLabel(l)}</option>))}
            </Select></div>
            <div className="flex-1" />
            <IconButton icon={X} label="이 언어 삭제" tone="danger" onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          </div>
          <FormField label="제목"><input value={r.title} onChange={(e) => set(i, { title: e.target.value })} className={inputCls + ' w-full'} /></FormField>
          <FormField label="본문"><textarea value={r.content} onChange={(e) => set(i, { content: e.target.value })} rows={2} className={areaCls + ' w-full'} /></FormField>
        </div>
      ))}
      {!filled && <p className="text-xs text-amber-600">추가한 언어에는 제목이나 본문 중 하나 이상을 입력하세요. 사용하지 않을 언어는 삭제하면 됩니다.</p>}
      {dup && <p className="text-xs text-amber-600">같은 언어가 중복 선택됐습니다. 중복된 언어를 삭제하세요.</p>}
    </div>
  )
}

export function ItemRowsField({ items, onChange, catalog, emptyText }: {
  items: ItemRow[]; onChange: (items: ItemRow[]) => void; catalog: CatalogItem[]; emptyText: string
}) {
  const set = (i: number, patch: Partial<ItemRow>) => onChange(items.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-neutral-500">보상 아이템</span>
        <Button variant="link" size="sm" onClick={() => onChange([...items, { key: catalog[0]?.key ?? '', count: 1 }])}><Plus className="w-3 h-3" />추가</Button>
      </div>
      {items.length === 0 && <p className="text-xs text-neutral-400">{emptyText}</p>}
      {items.map((it, i) => (
        <div key={i} className="space-y-1">
          <div className="flex items-center gap-2">
            <Select value={it.key} onChange={(v) => set(i, { key: v })} className="flex-1 min-w-0">
              {catalog.map((c) => (<option key={c.key} value={c.key}>{itemOptionLabel(c)}</option>))}
            </Select>
            <input type="number" min={1} value={it.count} onChange={(e) => set(i, { count: Number(e.target.value) })} className={inputCls + ' w-24'} />
            <IconButton icon={X} label="이 보상 삭제" tone="danger" onClick={() => onChange(items.filter((_, j) => j !== i))} />
          </div>
          <BrokenItemNote mode={catalog.find((c) => c.key === it.key)?.grant_mode} />
        </div>
      ))}
      {catalog.length === 0 && <div className="text-xs text-amber-600">카탈로그가 비어 있습니다. 아이템 카탈로그 페이지에서 먼저 등록하세요.</div>}
    </div>
  )
}

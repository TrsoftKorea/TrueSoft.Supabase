import { useCallback, useEffect, useRef, useState } from 'react'
import { FormField } from '../components/ui/FormField'
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import type { ProjectTarget } from '../lib/projectTarget'
import { TableCard, type Column } from '../components/ui/DataTable'
import { EditDialog } from '../components/ui/EditDialog'
import { GroupBox } from '../components/ui/Card'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { PageHeader } from '../components/ui/PageHeader'
import { RefreshButton } from '../components/ui/FilterBar'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { Button } from '../components/ui/Button'
import { IconButton, IconButtonGap } from '../components/ui/IconButton'
import { StatusText, Tags } from '../components/ui/StatusText'
import { areaCls, inputCls } from '../components/ui/Input'
import { formatCount, itemLabels } from '../components/ui/format'
import { ItemRowsField, LangRowsField, fromLocalized, langRowsCheck, toLocalized, type ItemRow, type LangRow, type Localized } from '../components/MailFields'
import { defaultLangField, useDefaultLanguage } from '../lib/languages'
import type { CatalogItem } from '../lib/gameItems'

/**
 * 결제 상품 — 상품마다 결제하면 넣을 우편(제목·본문·아이템·기한)을 정한다. 등록한 상품은 결제가 확인되면 서버가 우편함에 넣고,
 * 등록하지 않은 상품은 게임이 바로 지급한다. 결제가 있었는데 등록이 없는 상품도 목록에 「미등록」으로 나온다.
 */
type ProductRow = {
  product_id: string
  configured: boolean
  title: string | null
  content: string | null
  localized: Localized | null
  items: ItemRow[] | null
  updated_at: string | null
  updated_by: string | null
  recent_count: number
}
type Form = { productId: string; title: string; content: string; langs: LangRow[]; items: ItemRow[] }
const PRODUCT_ID = /^[A-Za-z0-9._-]{1,200}$/

export default function PurchaseProducts({ target, onUnauthenticated }: { target: ProjectTarget; onUnauthenticated: () => void }) {
  const [rows, setRows] = useState<ProductRow[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<CatalogItem[]>([])
  const [form, setForm] = useState<Form | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [delTarget, setDelTarget] = useState<ProductRow | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [delError, setDelError] = useState('')
  const defaultLang = useDefaultLanguage(target)
  const reqRef = useRef(0)

  const report = useCallback((e: unknown, fallback: string) => {
    if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return '' }
    return e instanceof Error ? e.message : fallback
  }, [onUnauthenticated])

  const load = useCallback(async () => {
    const req = ++reqRef.current
    setLoading(true)
    try {
      const res = await callAdmin<{ rows: ProductRow[] }>(target, 'purchaseProducts.list')
      if (req !== reqRef.current) return
      setRows(res.rows)
      setFailed(false)
    } catch (e) {
      if (req !== reqRef.current) return
      setFailed(true)
      const m = report(e, '결제 상품을 불러오지 못했습니다.')
      if (m) setError(m)
    } finally {
      if (req === reqRef.current) setLoading(false)
    }
  }, [target, report])

  useEffect(() => { void load() }, [load])

  // 아이템 카탈로그는 창에서만 쓴다 — 못 불러오면 창 안에서 알린다(빈 목록으로 저장하지 않게).
  const [lookupError, setLookupError] = useState('')
  useEffect(() => {
    let alive = true
    setLookupError('')
    callAdmin<CatalogItem[]>(target, 'gameItems.list')
      .then((items) => { if (alive) setCatalog(items) })
      .catch((e) => { if (alive) setLookupError(report(e, '아이템 카탈로그를 불러오지 못했습니다.')) })
    return () => { alive = false }
  }, [target, report])

  const open = (r: ProductRow | null) => {
    setFormError('')
    setIsNew(!r)
    setForm({
      productId: r?.product_id ?? '',
      title: r?.title ?? '',
      content: r?.content ?? '',
      langs: fromLocalized(r?.localized),
      items: (r?.items ?? []).map((x) => ({ key: x.key, count: Number(x.count) })),
    })
  }

  const taken = new Set(rows.filter((r) => r.configured).map((r) => r.product_id))
  const idOk = !!form && PRODUCT_ID.test(form.productId.trim()) && !(isNew && taken.has(form.productId.trim()))
  const canSave = !!form && idOk && form.title.trim() !== '' && langRowsCheck(form.langs).ok
    && form.items.length > 0 && form.items.every((it) => it.key && Number(it.count) > 0) && !lookupError

  const save = async () => {
    if (!form || !canSave) return
    setSaving(true)
    setFormError('')
    try {
      await callAdmin(target, 'purchaseProducts.set', {
        productId: form.productId.trim(),
        title: form.title.trim(),
        content: form.content,
        localized: toLocalized(form.langs),
        items: form.items.map((it) => ({ key: it.key, count: Number(it.count) })),
      })
      setForm(null)
      void load()
    } catch (e) {
      setFormError(report(e, '저장하지 못했습니다.'))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!delTarget) return
    setDeleting(true)
    setDelError('')
    try {
      await callAdmin(target, 'purchaseProducts.delete', { productId: delTarget.product_id })
      setDelTarget(null)
      void load()
    } catch (e) {
      setDelError(report(e, '삭제하지 못했습니다.'))
    } finally {
      setDeleting(false)
    }
  }

  const columns: Column<ProductRow>[] = [
    { key: 'id', header: '상품 ID', kind: 'mono', cardTitle: true, cell: (r) => r.product_id },
    { key: 'state', header: '상태', kind: 'status', cell: (r) => (r.configured ? <StatusText tone="ok">등록</StatusText> : <StatusText tone="warn">미등록</StatusText>) },
    {
      key: 'title', header: '우편', kind: 'text', full: (r) => r.title ?? '', cell: (r) => (r.configured ? (
        <div className="space-y-1">
          <div className="truncate">{r.title}</div>
          {r.items && r.items.length > 0 && <Tags wrap items={itemLabels(r.items, catalog)} />}
        </div>
      ) : null),
    },
    { key: 'recent', header: '최근 90일 결제', kind: 'number', cell: (r) => `${formatCount(r.recent_count)}건` },
    {
      key: 'actions', header: '', kind: 'actions', cell: (r) => (
        <span className="inline-flex gap-1.5">
          {r.configured
            ? <IconButton icon={Pencil} label="수정" onClick={() => open(r)} />
            : <IconButton icon={Plus} label="등록" onClick={() => open({ ...r, title: null })} />}
          {r.configured ? <IconButton icon={Trash2} label="삭제" tone="danger" onClick={() => { setDelError(''); setDelTarget(r) }} /> : <IconButtonGap />}
        </span>
      ),
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="결제 상품"
        description="상품을 결제하면 우편함으로 보낼 내용을 정합니다."
        actions={<>
          <RefreshButton onClick={() => void load()} loading={loading} />
          <Button variant="primary" size="compact" onClick={() => open(null)}><Plus className="w-3.5 h-3.5" />상품 등록</Button>
        </>}
      />
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      <TableCard
        columns={columns}
        rows={rows}
        rowKey={(r) => r.product_id}
        loading={loading && rows.length === 0}
        failed={failed && rows.length === 0}
        emptyText="등록했거나 결제가 있었던 상품이 없습니다."
      />

      {form && (
        <EditDialog
          size="xl"
          title={isNew ? '상품 등록' : '상품 수정'}
          description={isNew ? undefined : form.productId}
          busy={saving}
          onClose={() => setForm(null)}
          error={formError || lookupError || undefined}
          footer={<>
            <Button onClick={() => setForm(null)} disabled={saving}>취소</Button>
            <Button variant="primary" onClick={() => void save()} disabled={!canSave || saving}>
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}저장
            </Button>
          </>}
        >
          <div className="space-y-4">
            {isNew && (
              <FormField label="상품 ID" hint="스토어에 등록한 상품 ID를 그대로 넣습니다. 영문·숫자·마침표·밑줄·하이픈만 씁니다.">
                <input value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })} className={inputCls + ' w-full font-mono'} />
                {form.productId.trim() && taken.has(form.productId.trim()) && <span className="block text-xs text-amber-600">이미 등록된 상품입니다.</span>}
              </FormField>
            )}
            <GroupBox title="우편 설정">
              <div className="p-4 space-y-4">
                <p className="text-xs text-neutral-500">결제한 플레이어가 우편함에서 받는 우편입니다.</p>
                <FormField label={defaultLangField(defaultLang, '제목')}>
                  <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inputCls + ' w-full'} />
                </FormField>
                <FormField label={defaultLangField(defaultLang, '본문')}>
                  <textarea value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} rows={3} className={areaCls + ' w-full'} />
                </FormField>
                <LangRowsField rows={form.langs} onChange={(langs) => setForm({ ...form, langs })} defaultLang={defaultLang} />
                <div className="border-t border-neutral-100 pt-4">
                  <ItemRowsField items={form.items} onChange={(items) => setForm({ ...form, items })} catalog={catalog} emptyText="보상 아이템을 하나 이상 넣습니다." />
                </div>
              </div>
            </GroupBox>
          </div>
        </EditDialog>
      )}

      <ConfirmDialog
        open={!!delTarget}
        title="상품 등록 삭제"
        description={<>
          <span className="block font-mono">{delTarget?.product_id}</span>
          <span className="block mt-1">지우면 이 상품은 우편 없이 게임에서 바로 지급됩니다.</span>
        </>}
        confirmLabel="삭제"
        danger
        busy={deleting}
        error={delError || undefined}
        onConfirm={() => void remove()}
        onCancel={() => setDelTarget(null)}
      />
    </div>
  )
}

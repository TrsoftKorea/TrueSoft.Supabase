import { useEffect, useState, useCallback } from 'react'
import { Plus, Pencil, Trash2, X, Loader2, List, Download } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../lib/api'
import { downloadCsv, todayStamp } from '../lib/csv'
import type { ProjectTarget } from '../lib/projectTarget'
import { inputCls } from '../components/ui/Input'
import { PageHeader } from '../components/ui/PageHeader'
import { DataTable, TableCard, type Column } from '../components/ui/DataTable'
import { StatusText } from '../components/ui/StatusText'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { EditDialog } from '../components/ui/EditDialog'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { formatDateTime, formatCount, toDatetimeLocal } from '../components/ui/format'
import { Button } from '../components/ui/Button'
import { Segmented } from '../components/ui/Segmented'
import { RefreshButton } from '../components/ui/FilterBar'
import { PlayerLink } from '../components/ui/PlayerLink'
import { brokenItemsIn, itemOptionLabel, type CatalogItem } from '../lib/gameItems'
import { BrokenItemNote, BrokenItemsConfirm } from '../components/ItemGrantNote'

type ItemRow = { key: string; count: number }
type GameItem = CatalogItem
type CategoryRow = { key: string; display_name: string }

// 쿠폰 종류 이름 — 고르는 칸과 목록 표가 같은 이름을 쓴다.
const KIND_NAME: Record<'normal' | 'keyword', string> = { normal: '1회용 코드', keyword: '공용 코드' }

type Coupon = {
  id: string
  kind: 'normal' | 'keyword'
  title: string
  content: string
  category: string
  items: ItemRow[] | null
  expires_at: string | null
  mail_expires_days: number
  max_uses: number | null
  used_count: number
  is_active: boolean
  created_at: string
  code: string | null
  issued_count: number
}

type CodeRow = { code: string; redeemed_at: string | null; account_id: string | null; user_id: string | null; display_name?: string | null }

const KEYWORD_RE = /^[A-Z0-9_-]+$/

/** "12 / 100 (12%)". 1회용은 발급 수 대비, 공용은 최대 사용 횟수 대비. 공용 무제한도 같은 꼴로 "312 / 무제한". */
function usageText(c: Coupon): string {
  const cap = c.kind === 'keyword' ? c.max_uses : c.issued_count
  if (cap == null) return `${formatCount(c.used_count)} / 무제한`
  const rate = cap > 0 ? Math.round((c.used_count / cap) * 1000) / 10 : 0
  return `${formatCount(c.used_count)} / ${formatCount(cap)} (${rate}%)`
}


function CodesModal({ target, onUnauthenticated, coupon, onClose }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  coupon: Coupon
  onClose: () => void
}) {
  const [rows, setRows] = useState<CodeRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        setRows(await callAdmin<CodeRow[]>(target, 'coupons.codes', { id: coupon.id }))
      } catch (e: unknown) {
        if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
        setError(e instanceof Error ? e.message : '불러오지 못했습니다.')
      } finally { setLoading(false) }
    })()
  }, [target, coupon.id, onUnauthenticated])

  const [exporting, setExporting] = useState(false)
  // 내려받기 실패가 목록 자리를 덮지 않도록 목록 오류와 따로 둔다.
  const [exportError, setExportError] = useState('')
  const exportCsv = async () => {
    setExporting(true)
    setExportError('')
    try {
      const all = await callAdmin<CodeRow[]>(target, 'coupons.codes', { id: coupon.id, all: true })
      downloadCsv(
        `쿠폰코드_${coupon.title}_${todayStamp()}.csv`,
        ['코드', '상태', '사용 시각', '유저 ID', '계정 ID'],
        all.map((r) => [
          r.code,
          r.redeemed_at ? '사용함' : '사용하지 않음',
          r.redeemed_at ? formatDateTime(r.redeemed_at) : '',
          r.user_id,
          r.account_id,
        ]),
      )
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setExportError(e instanceof Error ? e.message : '다운로드하지 못했습니다.')
    } finally { setExporting(false) }
  }

  return (
    <EditDialog
      title="발급 코드"
      description={coupon.title}
      size="xl"
      flush
      error={exportError ? `CSV를 다운로드하지 못했습니다. ${exportError}` : undefined}
      onClose={onClose}
      actions={
        <Button size="sm" onClick={() => void exportCsv()} disabled={exporting || loading || rows.length === 0}>
          {exporting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}CSV 다운로드
        </Button>
      }
      footer={coupon.issued_count > 500 ? (
        <p className="mr-auto text-xs text-neutral-500">
          코드 {coupon.issued_count.toLocaleString('ko-KR')}개 중 앞의 500개만 보입니다. 전체는 CSV로 다운로드하세요.
        </p>
      ) : undefined}
    >
          {error ? (
            <div className="p-5 text-sm text-red-500">{error}</div>
          ) : (
            <DataTable
              maxHeight="max-h-[60vh]"
              loading={loading}
              emptyText="발급된 코드가 없습니다."
              columns={[
                { key: 'code', header: '코드', kind: 'mono', cell: (r) => r.code },
                { key: 'state', header: '상태', kind: 'status', cell: (r) => <StatusText tone={r.redeemed_at ? 'muted' : 'ok'}>{r.redeemed_at ? '사용됨' : '미사용'}</StatusText> },
                { key: 'at', header: '사용 시각', kind: 'datetime', cell: (r) => (r.redeemed_at ? formatDateTime(r.redeemed_at) : null) },
                { key: 'player', header: '플레이어', kind: 'name', cell: (r) => (r.redeemed_at ? <PlayerLink accountId={r.account_id} name={r.display_name} userId={r.user_id} /> : null) },
              ]}
              rows={rows}
              rowKey={(r, i) => `${r.code}-${i}`}
            />
          )}
    </EditDialog>
  )
}

function CouponModal({ target, onUnauthenticated, coupon, categories, catalog, onClose, onSaved }: {
  target: ProjectTarget
  onUnauthenticated: () => void
  coupon: Coupon | null
  categories: CategoryRow[]
  catalog: GameItem[]
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const isEdit = !!coupon
  const [kind, setKind] = useState<'normal' | 'keyword'>(coupon?.kind ?? 'normal')
  const [title, setTitle] = useState(coupon?.title ?? '')
  const [content, setContent] = useState(coupon?.content ?? '')
  const [category, setCategory] = useState(coupon?.category ?? 'default')
  const [items, setItems] = useState<ItemRow[]>(coupon?.items ?? [])
  const [expiresAt, setExpiresAt] = useState(toDatetimeLocal(coupon?.expires_at))
  const [mailExpiresDays, setMailExpiresDays] = useState(coupon?.mail_expires_days ?? 7)
  const [isActive, setIsActive] = useState(coupon?.is_active ?? true)
  const [maxUses, setMaxUses] = useState(coupon?.max_uses != null ? String(coupon.max_uses) : '')
  const [code, setCode] = useState(coupon?.code ?? '')
  const [prefix, setPrefix] = useState('')
  const [randomLen, setRandomLen] = useState(6)
  const [quantity, setQuantity] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [issuedMsg, setIssuedMsg] = useState('')

  const addItem = () => setItems((x) => [...x, { key: catalog[0]?.key ?? '', count: 1 }])
  const setItem = (i: number, patch: Partial<ItemRow>) => setItems((x) => x.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const delItem = (i: number) => setItems((x) => x.filter((_, j) => j !== i))

  // 수정 화면의 코드는 잠겨 있어 검사하지 않는다(이미 만들어진 코드).
  const codeInvalid = kind === 'keyword' && !isEdit && code.trim() !== '' && !KEYWORD_RE.test(code.trim())
  const canSubmit = title.trim() !== '' && mailExpiresDays > 0 &&
    (kind === 'normal' || (kind === 'keyword' && code.trim() !== '' && !codeInvalid))

  // 지급이 막힌 아이템을 담았으면 한 번 더 묻는다 — 막지는 않는다(게임에 처리 코드가 있을 수 있다).
  const brokenPicked = brokenItemsIn(items, catalog)
  const [askBroken, setAskBroken] = useState(false)
  const requestSubmit = () => {
    if (!canSubmit || loading || issuedMsg) return
    if (brokenPicked.length > 0) { setAskBroken(true); return }
    void submit()
  }

  const submit = async () => {
    setAskBroken(false)
    if (!canSubmit || loading || issuedMsg) return
    setError('')
    let maxUsesValue: number | null = null
    if (maxUses.trim() !== '') {
      maxUsesValue = Number(maxUses)
      if (Number.isNaN(maxUsesValue)) {
        setError('최대 사용 횟수는 숫자여야 합니다.')
        return
      }
    }
    setLoading(true); setIssuedMsg('')
    const common = {
      title: title.trim(),
      content,
      category: category.trim() || 'default',
      items: items.map((it) => ({ key: it.key, count: Number(it.count) })),
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      mailExpiresDays,
      isActive,
      maxUses: maxUsesValue,
    }
    try {
      if (isEdit) {
        await callAdmin(target, 'coupons.update', { id: coupon.id, ...common })
        onSaved(`"${common.title}" 쿠폰을 저장했습니다.`)
      } else {
        const res = await callAdmin<{ code?: string; issued: number }>(target, 'coupons.create', {
          ...common,
          kind,
          code: kind === 'keyword' ? code.trim().toUpperCase() : null,
          prefix,
          randomLen,
          quantity,
        })
        const msg = kind === 'keyword' ? `발급 완료 — 코드 ${res.code}` : `발급 완료 — ${formatCount(res.issued)}개`
        // 이 메시지가 서 있는 동안 발급 버튼은 계속 잠근다 — 닫히기 전 다시 누르면 한 번 더 발급된다.
        setIssuedMsg(msg)
        setTimeout(() => onSaved(`"${common.title}" 쿠폰 ${msg}`), 900)
      }
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : '실패했습니다.')
    } finally { setLoading(false) }
  }

  return (
    <EditDialog
      error={error || undefined}
      title={isEdit ? '쿠폰 수정' : '쿠폰 추가'}
      size="lg"
      busy={loading}
      onClose={onClose}
      footer={<>
        <Button variant="outline" onClick={onClose} disabled={loading}>취소</Button>
        <Button variant="primary" onClick={requestSubmit} disabled={loading || !canSubmit || !!issuedMsg}>
          {loading ? '저장 중…' : isEdit ? '저장' : '발급'}
        </Button>
      </>}
    >
          {!isEdit && (
            <div>
              <label className="block text-xs text-neutral-500 mb-1">종류</label>
              <Segmented
                value={kind}
                onChange={setKind}
                options={[{ v: 'normal', label: KIND_NAME.normal }, { v: 'keyword', label: KIND_NAME.keyword }]}
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-neutral-500 mb-1">분류</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls + ' w-full'}>
              {!categories.some((c) => c.key === 'default') && <option value="default">기본</option>}
              {categories.map((c) => (<option key={c.key} value={c.key}>{c.display_name || c.key}</option>))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-neutral-500 mb-1">제목</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls + ' w-full'} />
          </div>
          <div>
            <label className="block text-xs text-neutral-500 mb-1">본문</label>
            <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={3} className={inputCls + ' w-full h-auto py-2'} />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-neutral-500">보상 아이템</span>
              <button onClick={addItem} className="inline-flex items-center gap-1 text-xs text-[#1677ff]"><Plus className="w-3 h-3" />추가</button>
            </div>
            {items.map((it, i) => (
              <div key={i} className="space-y-1">
                <div className="flex items-center gap-2">
                  <select value={it.key} onChange={(e) => setItem(i, { key: e.target.value })} className={inputCls + ' flex-1'}>
                    {catalog.map((c) => (<option key={c.key} value={c.key}>{itemOptionLabel(c)}</option>))}
                  </select>
                  <input type="number" min={1} value={it.count} onChange={(e) => setItem(i, { count: Number(e.target.value) })} className={inputCls + ' w-24'} />
                  <button onClick={() => delItem(i)} title="이 보상 삭제" aria-label="이 보상 삭제" className="text-neutral-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
                </div>
                <BrokenItemNote mode={catalog.find((c) => c.key === it.key)?.grant_mode} />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-neutral-500 mb-1">사용 마감</label>
              <input type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} className={inputCls + ' w-full'} />
            </div>
            <div>
              <label className="block text-xs text-neutral-500 mb-1">우편 수령 기한</label>
              <div className="flex items-center gap-2">
                <input type="number" min={1} value={mailExpiresDays} onChange={(e) => setMailExpiresDays(Number(e.target.value))} className={inputCls + ' w-full'} />
                <span className="shrink-0 text-sm text-neutral-500">일</span>
              </div>
            </div>
          </div>

          {kind === 'keyword' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-neutral-500 mb-1">코드</label>
                <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={isEdit} className={inputCls + ' w-full font-mono disabled:bg-neutral-50 disabled:text-neutral-400' + (codeInvalid ? ' border-red-400' : '')} />
                {codeInvalid && <p className="mt-1 text-xs text-red-600">영문·숫자·밑줄(_)·하이픈(-)만 쓸 수 있습니다. 띄어쓰기는 안 됩니다.</p>}
              </div>
              <div>
                <label className="block text-xs text-neutral-500 mb-1">최대 사용 횟수</label>
                <input type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className={inputCls + ' w-full'} />
                <p className="mt-1 text-xs text-neutral-400">제한이 없으면 비워 둡니다.</p>
              </div>
            </div>
          )}

          {!isEdit && kind === 'normal' && (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-neutral-500 mb-1">접두어</label>
                <input value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase())} className={inputCls + ' w-full font-mono'} />
              </div>
              <div>
                <label className="block text-xs text-neutral-500 mb-1">코드 길이</label>
                <input type="number" min={1} value={randomLen} onChange={(e) => setRandomLen(Number(e.target.value))} className={inputCls + ' w-full'} />
              </div>
              <div>
                <label className="block text-xs text-neutral-500 mb-1">발급 수량</label>
                <input type="number" min={1} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} className={inputCls + ' w-full'} />
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="rounded" />
            활성
          </label>

          {issuedMsg && <div className="text-sm text-emerald-600">{issuedMsg}</div>}

          <ConfirmDialog
            open={askBroken}
            title={isEdit ? '쿠폰 저장' : '쿠폰 발급'}
            confirmLabel={isEdit ? '저장' : '발급'}
            danger
            onConfirm={() => { void submit() }}
            onCancel={() => setAskBroken(false)}
          >
            <BrokenItemsConfirm items={brokenPicked} />
          </ConfirmDialog>
    </EditDialog>
  )
}

export default function Coupons({
  target,
  onUnauthenticated,
}: {
  target: ProjectTarget
  onUnauthenticated: () => void
}) {
  const [rows, setRows] = useState<Coupon[]>([])
  const [loading, setLoading] = useState(true)
  const [categories, setCategories] = useState<CategoryRow[]>([])
  const [catalog, setCatalog] = useState<GameItem[]>([])
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editTarget, setEditTarget] = useState<Coupon | null>(null)
  const [codesTarget, setCodesTarget] = useState<Coupon | null>(null)
  const [delTarget, setDelTarget] = useState<Coupon | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [delError, setDelError] = useState('')

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await callAdmin<Coupon[]>(target, 'coupons.list'))
      setFailed(false)
    } catch (e: unknown) {
      report(e, '쿠폰 목록을 불러오지 못했습니다.')
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [target, report])

  useEffect(() => {
    void load()
    void (async () => {
      try {
        const [cat, items] = await Promise.all([
          callAdmin<{ rows: CategoryRow[] }>(target, 'mails.getCategories'),
          callAdmin<GameItem[]>(target, 'gameItems.list'),
        ])
        setCategories(cat.rows)
        setCatalog(items)
      } catch (e: unknown) {
        report(e, '불러오지 못했습니다.')
      }
    })()
  }, [target, load, report])

  const confirmDelete = async () => {
    if (!delTarget) return
    setDeleting(true)
    setDelError('')
    setNotice('')
    try {
      await callAdmin(target, 'coupons.delete', { id: delTarget.id })
      setDelTarget(null)
      await load()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setDelError(e instanceof Error ? e.message : '삭제하지 못했습니다.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="쿠폰"
        description="코드를 입력하면 보상을 지급하는 쿠폰을 관리합니다."
        actions={
          <>
            <RefreshButton onClick={() => void load()} loading={loading} />
            <Button variant="primary" size="compact" onClick={() => { setNotice(''); setShowModal(true) }}>
              <Plus className="w-4 h-4" />쿠폰 추가
            </Button>
          </>
        }
      />
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {notice && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{notice}</div>}

      <TableCard
        columns={[
          { key: 'title', header: '제목', kind: 'text', cardTitle: true, cell: (c) => c.title },
          { key: 'kind', header: '종류', kind: 'name', cell: (c) => KIND_NAME[c.kind] },
          {
            key: 'code', header: '코드', kind: 'name', cell: (c) => c.kind === 'keyword'
              ? <span className="font-mono text-[13px]">{c.code}</span>
              : `코드 ${formatCount(c.issued_count)}개`,
          },
          { key: 'usage', header: '사용률', kind: 'number', cell: (c) => usageText(c) },
          { key: 'status', header: '상태', kind: 'status', cell: (c) => <StatusText tone={c.is_active ? 'ok' : 'muted'}>{c.is_active ? '활성' : '비활성'}</StatusText> },
          { key: 'expires', header: '사용 마감', kind: 'datetime', cell: (c) => (c.expires_at ? formatDateTime(c.expires_at) : '무기한') },
          {
            key: 'actions', header: '', kind: 'actions', cell: (c) => (
              <span className="inline-flex gap-1.5">
                {/* 공용 코드는 볼 코드 목록이 없다 — 자리는 비워 두어 수정·삭제가 줄마다 같은 위치에 선다. */}
                {c.kind === 'normal' ? (
                  <button onClick={() => setCodesTarget(c)} title="코드 보기" aria-label="코드 보기" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700">
                    <List className="w-3.5 h-3.5" />
                  </button>
                ) : <span className="w-7 h-7" aria-hidden />}
                <button onClick={() => { setNotice(''); setEditTarget(c) }} title="수정" aria-label="수정" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-neutral-100 text-neutral-400 hover:text-neutral-700">
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => { setDelError(''); setDelTarget(c) }} title="삭제" aria-label="삭제" className="w-7 h-7 inline-flex items-center justify-center rounded hover:bg-red-50 text-neutral-400 hover:text-red-500">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </span>
            ),
          },
        ] satisfies Column<Coupon>[]}
        rows={rows}
        rowKey={(c) => c.id}
        loading={loading}
        failed={failed}
        emptyText="쿠폰이 없습니다."
      />

      {showModal && (
        <CouponModal target={target} onUnauthenticated={onUnauthenticated} coupon={null} categories={categories} catalog={catalog}
          onClose={() => setShowModal(false)} onSaved={(msg) => { setShowModal(false); setNotice(msg); void load() }} />
      )}
      {editTarget && (
        <CouponModal target={target} onUnauthenticated={onUnauthenticated} coupon={editTarget} categories={categories} catalog={catalog}
          onClose={() => setEditTarget(null)} onSaved={(msg) => { setEditTarget(null); setNotice(msg); void load() }} />
      )}
      {codesTarget && (
        <CodesModal target={target} onUnauthenticated={onUnauthenticated} coupon={codesTarget} onClose={() => setCodesTarget(null)} />
      )}

      <ConfirmDialog
        open={!!delTarget}
        title="쿠폰 삭제"
        confirmLabel="삭제"
        danger
        busy={deleting}
        error={delError || undefined}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDelTarget(null)}
        description="발급된 코드와 사용 이력이 함께 삭제됩니다. 이미 지급된 보상은 그대로 남습니다."
      >
        {delTarget && (
          <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">{delTarget.title}</div>
        )}
      </ConfirmDialog>
    </div>
  )
}

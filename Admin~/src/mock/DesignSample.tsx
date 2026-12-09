import { useState, type ReactNode } from 'react'
import { Check, ChevronUp, ExternalLink, Pencil, Plus, Trash2, X } from 'lucide-react'
import { CardHeader, FormCard, GroupBox, GroupTable, WhiteCard } from '../components/ui/Card'
import { PageHeader } from '../components/ui/PageHeader'
import { Tabs } from '../components/ui/Tabs'
import { SubTabs } from '../components/ui/SubTabs'
import { Segmented } from '../components/ui/Segmented'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { Button, ButtonLink } from '../components/ui/Button'
import { FormField } from '../components/ui/FormField'
import { Select } from '../components/ui/Select'
import { IconButton, IconButtonGap } from '../components/ui/IconButton'
import { CopyValue } from '../components/ui/CopyValue'
import { FilterBar, FilterField, RefreshButton, SearchActions } from '../components/ui/FilterBar'
import { Switch } from '../components/ui/Switch'
import { CountBadge } from '../components/ui/CountBadge'
import { areaCls, dangerInputCls, inputCls, inputCompactCls } from '../components/ui/Input'
import { InfoList } from '../components/ui/InfoList'
import { Pairs } from '../components/ui/Pairs'
import { Spaced } from '../components/ui/Spaced'
import { LastEdited } from '../components/ui/LastEdited'
import { StatusText, Tag, Tags, type Tone } from '../components/ui/StatusText'
import { StatusRows } from '../components/ui/StatusRows'
import { CardStack, TableCard, type Column } from '../components/ui/DataTable'
import { TableFooter } from '../components/ui/TableFooter'
import { AccountIdCell, PlayerLink } from '../components/ui/PlayerLink'
import { EditDialog } from '../components/ui/EditDialog'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { formatCount, formatDateTime, formatKRW } from '../components/ui/format'

/**
 * 부품 모음 — 가짜 데이터 콘솔에만 있다(일반 빌드에서 빠진다). 공용 부품(components/ui)과 디자인 값(theme.css)을 한 화면에
 * 모아 시안처럼 본다. 새 화면을 짜기 전에 여기서 쓸 부품을 고르고, 부품을 고치면 여기서 밝은·어두운 화면을 함께 본다.
 * 이 화면은 공용 부품만 쓴다 — 여기서 클래스로 짠 것이 있으면 그것은 부품이 되어야 한다는 뜻이다.
 * 공용 부품을 새로 만들면 이 화면에도 더한다.
 */

const COLORS: { name: string; cls: string }[] = [
  { name: 'brand', cls: 'bg-brand' },
  { name: 'brand-soft', cls: 'bg-brand-soft' },
  { name: 'night', cls: 'bg-night' },
  { name: 'surface', cls: 'bg-surface' },
  { name: 'neutral-50', cls: 'bg-neutral-50' },
  { name: 'neutral-200', cls: 'bg-neutral-200' },
  { name: 'neutral-500', cls: 'bg-neutral-500' },
  { name: 'neutral-900', cls: 'bg-neutral-900' },
  { name: 'red-600', cls: 'bg-red-600' },
  { name: 'amber-500', cls: 'bg-amber-500' },
  { name: 'emerald-600', cls: 'bg-emerald-600' },
]
const CHART = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5', 'bg-chart-6', 'bg-chart-muted']

const TONES: [Tone, string][] = [['ok', '정상'], ['warn', '주의'], ['bad', '실패'], ['muted', '해당 없음'], ['plain', '미수령']]

type Row = { id: string; at: string; name: string; account: string; title: string; amount: number; tone: Tone; state: string }
const ROWS: Row[] = [
  { id: '1', at: '2026-12-02T09:12:00+09:00', name: '용사김', account: '3f1c9a2e-0b7d-4c55-9f3e-1a2b3c4d5e6f', title: '첫 결제 보상 우편', amount: 33000, tone: 'ok', state: '받음' },
  { id: '2', at: '2026-12-01T21:40:00+09:00', name: '마법사이', account: '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d', title: '점검 보상 다이아 300개와 골드 10,000', amount: 5500, tone: 'plain', state: '안 받음' },
  { id: '3', at: '2026-11-30T08:05:00+09:00', name: '', account: 'c0ffee00-1111-4222-8333-444455556666', title: '이벤트 참여 보상', amount: 0, tone: 'bad', state: '실패' },
]

const COLUMNS: Column<Row>[] = [
  { key: 'at', header: '보낸 시각', kind: 'datetime', cell: (r) => formatDateTime(r.at) },
  { key: 'player', header: '플레이어', kind: 'name', cell: (r) => <PlayerLink accountId={r.account} name={r.name || null} /> },
  { key: 'account', header: '계정 ID', kind: 'mono', cell: (r) => <AccountIdCell accountId={r.account} /> },
  { key: 'title', header: '제목', kind: 'text', cell: (r) => r.title },
  { key: 'amount', header: '금액', kind: 'number', cell: (r) => (r.amount ? formatKRW(r.amount) : null) },
  { key: 'state', header: '상태', kind: 'status', cell: (r) => <StatusText tone={r.tone}>{r.state}</StatusText> },
  {
    key: 'actions', header: '', kind: 'actions', cell: () => (
      <span className="inline-flex gap-1.5">
        <IconButton icon={Pencil} label="수정" />
        <IconButton icon={Trash2} label="삭제" tone="danger" />
      </span>
    ),
  },
]

/** 부품 하나의 견본 칸 — 이름(부품 이름)과 보기. */
function Sample({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="font-mono text-xs text-neutral-500">{name}</div>
      {children}
    </div>
  )
}

export default function DesignSample() {
  const [tab, setTab] = useState<'values' | 'card' | 'table'>('values')
  const [sub, setSub] = useState<'a' | 'b'>('a')
  const [seg, setSeg] = useState<'day' | 'week' | 'month'>('week')
  const [on, setOn] = useState(true)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>('예시 오류 — 서버에 연결하지 못했습니다.')

  return (
    <div className="space-y-6">
      <PageHeader title="부품 모음" description="공용 부품과 디자인 값을 한 화면에 모아 봅니다." actions={<RefreshButton onClick={() => {}} />} />
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[['values', '디자인 값'], ['card', '카드와 입력'], ['table', '표와 창']]}
        actions={<Button variant="primary"><Plus className="w-4 h-4" />추가</Button>}
      />

      {tab === 'values' && (
        <>
          <WhiteCard className="p-5 space-y-5">
            <CardHeader title="색" description="값은 src/theme.css 에만 있습니다. 어두운 화면에서는 같은 이름이 어두운 값으로 바뀝니다." />
            <div className="flex flex-wrap gap-4">
              {COLORS.map((c) => (
                <div key={c.name} className="w-24 space-y-1">
                  <div className={`h-12 rounded-md border ${c.cls}`} />
                  <div className="font-mono text-xs text-neutral-600">{c.name}</div>
                </div>
              ))}
            </div>
            <Sample name="chart-1 ~ chart-6, chart-muted">
              <div className="flex gap-2">
                {CHART.map((c) => <div key={c} className={`h-6 w-12 rounded ${c}`} />)}
              </div>
            </Sample>
          </WhiteCard>

          <WhiteCard className="p-5 space-y-4">
            <CardHeader title="글자 크기" description="네 단계뿐입니다." />
            <div className="text-2xl font-semibold text-neutral-900">24px 페이지 제목 text-2xl</div>
            <div className="text-base font-semibold text-neutral-900">16px 카드 제목 text-base</div>
            <div className="text-sm text-neutral-900">14px 본문·표 내용·입력칸 text-sm</div>
            <div className="text-xs text-neutral-500">12px 칸 이름·표 머리·보조 안내 text-xs</div>
          </WhiteCard>

          <WhiteCard className="p-5 space-y-5">
            <CardHeader title="상태와 태그" />
            <Sample name="StatusText">
              <Spaced items={TONES.map(([t, label]) => <StatusText key={t} tone={t}>{label}</StatusText>)} />
            </Sample>
            <Sample name="Tag · Tags">
              <div className="flex flex-wrap items-center gap-3">
                <Tag>기본</Tag><Tag tone="brand">테스트</Tag><Tag tone="bad">환불</Tag>
                <Tags items={['한국어', 'English', '日本語']} />
              </div>
            </Sample>
            <Sample name="CountBadge">
              <div className="flex items-center gap-3"><CountBadge count={3} /><CountBadge count={120} /><CountBadge count={7} tone="warn" /></div>
            </Sample>
          </WhiteCard>

          <WhiteCard className="p-5 space-y-5">
            <CardHeader title="버튼" description="입력·추가·저장은 primary, 바꾸기는 outline, 지우기는 dangerOutline." />
            {(['md', 'compact', 'sm'] as const).map((size) => (
              <Sample key={size} name={`Button size="${size}"`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size={size} variant="primary"><Plus className="w-3.5 h-3.5" />추가</Button>
                  <Button size={size}><Pencil className="w-3.5 h-3.5" />수정</Button>
                  <Button size={size} variant="danger">취소</Button>
                  <Button size={size} variant="dangerOutline"><Trash2 className="w-3.5 h-3.5" />삭제</Button>
                  <Button size={size} variant="primary" disabled>저장</Button>
                </div>
              </Sample>
            ))}
            <Sample name='Button variant="link" · ButtonLink'>
              <div className="flex flex-wrap items-center gap-4">
                <Button variant="link" size="sm"><Plus className="w-3 h-3" />추가</Button>
                <Button variant="link">다시 불러오기</Button>
                <ButtonLink to="/design-sample"><ExternalLink className="w-3.5 h-3.5" />플레이어 데이터에서 열기</ButtonLink>
              </div>
            </Sample>
            <Sample name="IconButton · IconButtonGap">
              <div className="flex items-center gap-1.5">
                <IconButton icon={Pencil} label="수정" />
                <IconButton icon={Trash2} label="삭제" tone="danger" />
                <IconButtonGap />
                <IconButton icon={Check} label="확인" tone="ok" />
                <IconButton icon={Check} label="확인" tone="ok" busy />
                <IconButton icon={X} label="취소" />
                <IconButton icon={Pencil} label="수정" disabled />
              </div>
            </Sample>
            <Sample name="CopyValue">
              <CopyValue value="WELCOME2026" />
            </Sample>
            <Sample name="Select">
              <div className="flex flex-wrap items-center gap-3">
                <Select className="w-48" defaultValue="b"><option value="a">서버 1</option><option value="b">아시아 서버</option></Select>
                <Select size="compact" className="w-32" defaultValue="ko"><option value="ko">한국어</option><option value="en">English</option></Select>
                <Select className="w-40" disabled defaultValue="a"><option value="a">고를 수 없음</option></Select>
                <input className={inputCls + ' w-40'} defaultValue="입력칸과 나란히" />
              </div>
            </Sample>
            <Sample name="Select 펼친 목록 시안">
              {/* 시안 — 아직 부품이 아니다. 브라우저 기본 목록 대신 직접 그릴 때의 모습. */}
              <div className="flex flex-wrap items-start gap-6 pb-2">
                <div className="w-56">
                  <div className="h-9 pl-3 pr-2.5 flex items-center justify-between rounded-md border border-brand ring-2 ring-brand/30 bg-white text-sm text-neutral-900">
                    아시아 서버<ChevronUp className="w-4 h-4 text-neutral-500" />
                  </div>
                  <div className="mt-1 rounded-md border border-neutral-200 bg-white shadow-lg py-1 text-sm">
                    {['서버 1', '아시아 서버', '유럽 서버', '북미 서버'].map((o, i) => (
                      <div key={o} className={['flex items-center justify-between px-3 h-9',
                        i === 1 ? 'bg-brand-soft text-brand font-medium' : i === 2 ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-700'].join(' ')}>
                        {o}{i === 1 && <Check className="w-4 h-4" />}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="text-xs text-neutral-500 space-y-1 pt-2">
                  <div>고른 값 — 옅은 파란 바탕 + 체크</div>
                  <div>마우스를 올린 줄 — 옅은 회색 바탕</div>
                </div>
              </div>
            </Sample>
            <Sample name="Tag onRemove">
              <div className="flex gap-1.5"><Tag onRemove={() => {}} removeLabel="용사김 빼기">용사김</Tag><Tag onRemove={() => {}}>마법사이</Tag></div>
            </Sample>
            <Sample name="RefreshButton · Switch">
              <div className="flex items-center gap-4">
                <RefreshButton onClick={() => {}} />
                <RefreshButton onClick={() => {}} loading />
                <Switch value={on} onChange={setOn} label="사용" />
              </div>
            </Sample>
          </WhiteCard>
        </>
      )}

      {tab === 'card' && (
        <>
          <SubTabs value={sub} onChange={setSub} tabs={[['a', '카드'], ['b', '입력칸']]} />
          {sub === 'a' && (
            <>
              <WhiteCard className="p-5 space-y-5">
                <CardHeader
                  title="카드 제목"
                  description="제목만으로 뜻이 분명하지 않을 때만 설명을 붙입니다."
                  actions={<Segmented value={seg} onChange={setSeg} options={[{ v: 'day', label: '일' }, { v: 'week', label: '주' }, { v: 'month', label: '월' }]} />}
                />
                <Sample name="InfoList">
                  <InfoList items={[
                    { label: '플랫폼', value: 'android' },
                    { label: '앱 버전', value: '1.4.2' },
                    { label: '대상 수', value: formatCount(1234), tone: 'danger' },
                    { label: '메모', value: null },
                    { label: '메시지', value: '긴 글은 한 줄을 다 씁니다. 좁은 칸에 넣으면 몇 글자마다 줄이 꺾이기 때문입니다.', wide: true },
                  ]} />
                </Sample>
                <Sample name="Pairs">
                  <Pairs items={[{ label: 'gold', value: '900' }, { label: 'level', value: '11' }, { label: 'gem', value: '없음', tone: 'muted' }]} />
                </Sample>
                <Sample name="Spaced">
                  <Spaced items={['level', <span key="t" className="text-neutral-500">숫자</span>]} />
                </Sample>
                <Sample name="LastEdited">
                  <LastEdited at="2026-12-01T14:20:00+09:00" by="운영자 김" />
                </Sample>
              </WhiteCard>

              <WhiteCard className="p-5 space-y-4">
                <CardHeader title="묶음 상자" />
                <GroupBox title="Google 로그인" actions={<><span className="text-xs text-neutral-500">사용</span><Switch value={on} onChange={setOn} label="사용" /></>}>
                  {on && (
                    <GroupTable status>
                      {[['웹 클라이언트 ID', '로그인 창에 쓰는 ID', true], ['iOS 클라이언트 ID', 'iOS 앱의 고유 ID', false]].map(([name, about, set]) => (
                        <tr key={String(name)} className="border-t border-neutral-100 first:border-t-0">
                          <td className="py-2 pl-4 pr-4">
                            <div className="text-neutral-800">{name}</div>
                            <div className="text-xs text-neutral-500">{about}</div>
                          </td>
                          <td className="py-2 pr-4 text-xs text-neutral-400">{set ? '수정 2026. 12. 1.' : null}</td>
                          <td className="py-2 pr-3 text-right"><StatusText tone={set ? 'ok' : 'bad'}>{set ? '있음' : '없음'}</StatusText></td>
                          <td className="py-2 pr-4 text-right whitespace-nowrap">
                            {set
                              ? <Button size="sm"><Pencil className="w-3 h-3" />바꾸기</Button>
                              : <Button size="sm" variant="primary"><Plus className="w-3 h-3" />입력</Button>}
                          </td>
                        </tr>
                      ))}
                    </GroupTable>
                  )}
                </GroupBox>
              </WhiteCard>

              <WhiteCard className="p-5 space-y-4">
                <CardHeader title="자동 작업 상태" />
                <StatusRows items={[
                  { label: '구글 환불 확인', tone: 'ok', state: '정상', at: '2026. 12. 2. 13:00', facts: [{ label: '새 환불', value: '1건' }, { label: '확인한 결제', value: '50건' }] },
                  { label: '환율표 받기', tone: 'bad', state: '하루 넘게 안 돎', at: null, note: '서버 연결값이 없습니다.' },
                ]} />
              </WhiteCard>
            </>
          )}

          {sub === 'b' && (
            <FormCard>
              <CardHeader title="값을 넣는 카드" description="FormCard — 카드는 전체 폭, 안쪽 입력칸은 읽기 좋은 폭으로 묶입니다." />
              <FormField label="이름">
                <input className={inputCls + ' w-full'} defaultValue="새 시즌 보상" />
              </FormField>
              <FormField label="고르기">
                <Select className="w-full" defaultValue="b"><option value="a">서버 1</option><option value="b">서버 2</option></Select>
              </FormField>
              <FormField label="본문">
                <textarea className={areaCls + ' w-full'} rows={3} defaultValue="여러 줄 입력칸입니다." />
              </FormField>
              <div className="flex items-center gap-3">
                <input className={inputCompactCls + ' w-24'} defaultValue="300" />
                <span className="text-xs text-neutral-500">표 안의 작은 칸</span>
              </div>
              <FormField label="지우기 확인" hint="확인 글자를 그대로 넣습니다.">
                <input className={dangerInputCls + ' w-full'} defaultValue="DELETE ALL PLAYERS" />
              </FormField>
              <div className="flex gap-2"><Button>취소</Button><Button variant="primary">저장</Button></div>
            </FormCard>
          )}
        </>
      )}

      {tab === 'table' && (
        <>
          <WhiteCard className="p-5">
            <FilterBar>
              <FilterField label="닉네임"><input className={inputCls + ' w-48'} /></FilterField>
              <FilterField label="기간"><Segmented value={seg} onChange={setSeg} options={[{ v: 'day', label: '일' }, { v: 'week', label: '주' }, { v: 'month', label: '월' }]} /></FilterField>
              <SearchActions onSearch={() => {}} onReset={() => {}} />
              <RefreshButton onClick={() => {}} className="ml-auto" />
            </FilterBar>
          </WhiteCard>
          <CardStack>
            <TableCard
              title="우편 내역"
              actions={<Button variant="dangerOutline" disabled={picked.size === 0} onClick={() => setConfirm(true)}><Trash2 className="w-4 h-4" />우편 삭제</Button>}
              columns={COLUMNS}
              rows={ROWS}
              rowKey={(r) => r.id}
              select={{ picked, onChange: setPicked, can: (r) => r.tone !== 'bad', blockedTitle: '실패한 우편은 고를 수 없습니다.' }}
              footer={<TableFooter summary={`${ROWS.length}건`} page={page} totalPages={3} onPageChange={setPage} />}
            />
            <TableCard title="빈 목록" columns={COLUMNS} rows={[]} rowKey={(r) => r.id} emptyText="우편이 없습니다." />
            <TableCard title="불러오기 실패" columns={COLUMNS} rows={[]} rowKey={(r) => r.id} failed />
          </CardStack>
          <WhiteCard className="p-5 space-y-3">
            <CardHeader title="창" />
            <div className="flex gap-2">
              <Button onClick={() => setEdit(true)}><Pencil className="w-4 h-4" />EditDialog</Button>
              <Button variant="dangerOutline" onClick={() => setConfirm(true)}><Trash2 className="w-4 h-4" />ConfirmDialog</Button>
            </div>
          </WhiteCard>
        </>
      )}

      {edit && (
        <EditDialog
          title="필드 수정"
          description="level"
          onClose={() => setEdit(false)}
          error="예시 오류 — 저장하지 못했습니다."
          footer={<><Button onClick={() => setEdit(false)}>취소</Button><Button variant="primary" onClick={() => setEdit(false)}>저장</Button></>}
        >
          <FormField label="기본값">
            <input className={inputCls + ' w-full'} defaultValue="1" />
          </FormField>
        </EditDialog>
      )}
      <ConfirmDialog
        open={confirm}
        title="우편 삭제"
        description="받지 않은 우편을 지웁니다. 되돌릴 수 없습니다."
        confirmLabel="삭제"
        danger
        onConfirm={() => setConfirm(false)}
        onCancel={() => setConfirm(false)}
      />
    </div>
  )
}

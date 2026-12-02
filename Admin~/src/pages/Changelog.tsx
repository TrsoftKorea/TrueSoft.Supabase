import { useEffect, useState } from 'react'
import { CHANGELOG, itemImage, itemText, markChangesSeen, readSeenChange } from '../changelog'
import { PageHeader } from '../components/ui/PageHeader'
import { CardHeader, WhiteCard } from '../components/ui/Card'
import { Tag } from '../components/ui/StatusText'
import { EditDialog } from '../components/ui/EditDialog'

/** "2026-11-27" → "11월 27일"(올해가 아니면 연도까지). */
function dateTitle(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return y === new Date().getFullYear() ? `${m}월 ${d}일` : `${y}년 ${m}월 ${d}일`
}

/** 콘솔이 달라진 점 — 게시한 날짜별. 내용은 src/changelog.ts. */
export default function Changelog() {
  // 이 화면을 열기 전에 본 날짜 — 그보다 새 묶음에 「새」 표시를 단다. 처음 여는 사람은 전부 새것이라 달지 않는다.
  // 열자마자 본 것으로 적는다.
  const [seenBefore] = useState(readSeenChange)
  useEffect(() => { markChangesSeen() }, [])
  const [zoom, setZoom] = useState<{ src: string; text: string } | null>(null)

  return (
    <div className="space-y-4">
      <PageHeader title="새 기능" description="콘솔에서 달라진 점을 게시한 날짜별로 봅니다." />
      {CHANGELOG.map((e) => (
        <WhiteCard key={e.date} className="p-5 space-y-3">
          <CardHeader title={<span className="inline-flex items-center gap-2">{dateTitle(e.date)}{seenBefore && e.date > seenBefore && <Tag>NEW</Tag>}</span>} />
          <ul className="list-disc pl-5 space-y-4 text-sm text-neutral-700 leading-relaxed">
            {e.items.map((item) => {
              const text = itemText(item)
              const src = itemImage(item)
              return (
                <li key={text}>
                  {text}
                  {src && (
                    // 카드 안에서는 작게 미리 보이고 누르면 창에서 크게 — 실제 크기보다 늘리지 않고, 좁은 화면에서는 폭에 맞춰 줄인다.
                    <button type="button" onClick={() => setZoom({ src, text })} className="mt-2 block max-w-full sm:max-w-xl cursor-zoom-in" aria-label="이미지 크게 보기">
                      <img src={src} alt="" loading="lazy" className="block max-w-full h-auto max-h-64 rounded-md border border-neutral-300" />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </WhiteCard>
      ))}
      {zoom && (
        <EditDialog title="이미지" description={zoom.text} size="xxl" onClose={() => setZoom(null)}>
          <img src={zoom.src} alt="" className="block max-w-full h-auto mx-auto rounded-md border border-neutral-300" />
        </EditDialog>
      )}
    </div>
  )
}

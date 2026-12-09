import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { copyToClipboard } from '../../lib/clipboard'

/** 복사되는 값 하나 — 값과 복사 아이콘을 한 상자에 붙인다. 높이는 Button size="sm" 과 같다. */
export function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (await copyToClipboard(value)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={copied ? '복사됨' : '복사'}
      aria-label={`${value} 복사`}
      className="inline-flex items-stretch rounded border border-neutral-300 bg-white text-xs hover:bg-neutral-50"
    >
      <span className="px-2 py-1 font-mono font-semibold text-neutral-900">{value}</span>
      <span className="flex items-center border-l border-neutral-300 px-1.5 text-neutral-500">
        {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
      </span>
    </button>
  )
}

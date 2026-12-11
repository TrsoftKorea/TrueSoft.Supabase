import { useCallback, useEffect, useState } from 'react'
import { Unplug } from 'lucide-react'
import { callHub } from '../lib/api'
import { mcpUrl, type AiConnection } from '../lib/aiConnect'
import { EditDialog } from './ui/EditDialog'
import { Button } from './ui/Button'
import { CopyValue } from './ui/CopyValue'
import { DataTable } from './ui/DataTable'
import { IconButton } from './ui/IconButton'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { formatDateTime } from './ui/format'

/**
 * AI 연결 — 운영자 계정 하나로 들어갈 수 있는 모든 프로젝트에 걸리므로 프로젝트 설정이 아니라 프로젝트 선택 화면에서 연다.
 * 연결 주소를 Claude 의 커스텀 커넥터에 넣으면 이 계정으로 로그인해 연결된다. 내 연결만 보이고 끊을 수 있다.
 */
export default function AiConnectDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<AiConnection[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState('')
  const [target, setTarget] = useState<AiConnection | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      setRows(await callHub<AiConnection[]>('ai.connections.list'))
    } catch (e: unknown) {
      setFailed(true)
      setError(e instanceof Error ? e.message : '연결 목록을 불러오지 못했습니다.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const revoke = async () => {
    if (!target) return
    setBusy(true)
    setError('')
    try {
      await callHub('ai.connections.revoke', { id: target.id })
      setTarget(null)
      await load()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '연결을 끊지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <EditDialog
      title="AI 연결"
      size="xl"
      onClose={onClose}
      error={error || undefined}
      footer={<Button onClick={onClose}>닫기</Button>}
    >
      <div className="space-y-1.5">
        <div className="text-xs text-neutral-500">연결 주소</div>
        <CopyValue value={mcpUrl()} />
        <p className="text-xs text-neutral-500">Claude 의 커넥터 설정에서 이 주소로 커스텀 커넥터를 추가하고, 콘솔 계정으로 로그인해 허용합니다.</p>
      </div>
      <div className="space-y-1.5">
        <div className="text-xs text-neutral-500">내 연결</div>
        <DataTable
          columns={[
            { key: 'name', header: '앱', kind: 'name', cell: (r) => r.client_name || 'AI 앱' },
            { key: 'created', header: '연결한 시각', kind: 'datetime', sortValue: (r) => r.created_at, cell: (r) => formatDateTime(r.created_at) },
            { key: 'used', header: '마지막 사용', kind: 'datetime', sortValue: (r) => r.last_used_at, cell: (r) => (r.last_used_at ? formatDateTime(r.last_used_at) : null) },
            {
              key: 'actions', header: '', kind: 'actions',
              cell: (r) => <IconButton icon={Unplug} label="연결 끊기" tone="danger" onClick={() => { setError(''); setTarget(r) }} />,
            },
          ]}
          rows={rows}
          rowKey={(r) => r.id}
          loading={loading}
          failed={failed}
          emptyText="연결된 AI 가 없습니다."
        />
      </div>
      <ConfirmDialog
        open={target !== null}
        title="연결 끊기"
        description="이 AI 는 다시 연결하기 전까지 콘솔을 쓸 수 없습니다."
        confirmLabel="끊기"
        danger
        busy={busy}
        onConfirm={() => void revoke()}
        onCancel={() => setTarget(null)}
      />
    </EditDialog>
  )
}

import { useEffect, useRef, useState } from 'react'
import { callAdmin, NotAuthenticatedError } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { PLAYNANOO_BLOCKED } from '../../lib/playnanoo'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { dangerInputCls } from '../../components/ui/Input'

/** 확인 창이 보여 줄 대상. 유저 ID 를 모르면 계정 ID 를 대신 보이고 입력받는다. */
export type AccountTarget = { accountId: string; userId: string | null; name: string | null }

const REASON_TEXT: Record<string, string> = {
  ...PLAYNANOO_BLOCKED,
  withdrawal_not_scheduled: '삭제 예정 시각이 지나 취소할 수 없습니다. 곧 삭제됩니다.',
  profile_not_found: '이미 삭제된 계정입니다.',
  withdrawal_delete_account_missing: '이미 삭제된 계정입니다.',
}
const reasonText = (e: unknown, fallback: string) => {
  const msg = e instanceof Error ? e.message : ''
  const key = Object.keys(REASON_TEXT).find((k) => msg.includes(k))
  return key ? REASON_TEXT[key]! : msg || fallback
}

function Who({ who }: { who: AccountTarget }) {
  return (
    <div className="text-sm text-neutral-700">
      <div>{who.name || '닉네임 없음'}</div>
      <div className="font-mono text-xs text-neutral-500">{who.userId ?? who.accountId}</div>
    </div>
  )
}

/** 창은 늘 붙어 있다 — 대상이 바뀌면(열고 닫을 때 포함) 앞 계정의 오류를 지운다. 요청 중에 다시 부르면 무시한다(Enter 연타). */
function useRun(target: ProjectTarget, onUnauthenticated: () => void, accountId: string | undefined) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  useEffect(() => { setError('') }, [accountId])
  const run = async <T,>(action: string, accountId: string, fallback: string, done: (data: T) => void) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      done(await callAdmin<T>(target, action, { accountId }))
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setError(reasonText(e, fallback))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, error, run }
}

/** 탈퇴 취소 — 게임·고객센터 웹의 취소와 같은 결과. 탈퇴 신청 탭과 플레이어 상세가 함께 쓴다. */
export function CancelWithdrawalDialog({
  target, who, onUnauthenticated, onClose, onDone,
}: {
  target: ProjectTarget
  who: AccountTarget | null
  onUnauthenticated: () => void
  onClose: () => void
  onDone: () => void
}) {
  const { busy, error, run } = useRun(target, onUnauthenticated, who?.accountId)
  return (
    <ConfirmDialog
      open={!!who}
      title="탈퇴를 취소할까요?"
      description="계정과 데이터가 그대로 남고, 플레이어는 다시 로그인할 수 있습니다."
      confirmLabel="탈퇴 취소"
      busy={busy}
      error={error}
      onConfirm={() => who && void run('withdrawals.cancel', who.accountId, '취소하지 못했습니다.', () => onDone())}
      onCancel={onClose}
    >
      {who && <Who who={who} />}
    </ConfirmDialog>
  )
}

/**
 * 계정 바로 삭제(마스터 전용) — 탈퇴 정리 작업과 같은 절차로 지운다. 되돌릴 수 없어 유저 ID 를 그대로 넣어야 눌린다.
 * 정리 작업이 바로 못 지우면 deleted 가 false 로 오고, 30분 안에 지워진다.
 */
export function DeleteAccountDialog({
  target, who, onUnauthenticated, onClose, onDone,
}: {
  target: ProjectTarget
  who: AccountTarget | null
  onUnauthenticated: () => void
  onClose: () => void
  onDone: (deleted: boolean) => void
}) {
  const { busy, error, run } = useRun(target, onUnauthenticated, who?.accountId)
  const [typed, setTyped] = useState('')
  useEffect(() => { setTyped('') }, [who?.accountId])
  const expected = who ? who.userId ?? who.accountId : ''
  const ok = !!who && typed.trim() === expected
  const submit = () => {
    if (!who || !ok || busy) return
    void run<{ deleted: boolean }>('withdrawals.deleteNow', who.accountId, '삭제하지 못했습니다.', (d) => { setTyped(''); onDone(!!d?.deleted) })
  }
  return (
    <ConfirmDialog
      open={!!who}
      title="계정을 삭제할까요?"
      confirmLabel="삭제"
      danger
      busy={busy}
      confirmDisabled={!ok}
      error={error}
      onConfirm={submit}
      onCancel={() => { setTyped(''); onClose() }}
    >
      {who && (
        <div className="space-y-3">
          <Who who={who} />
          <p className="text-sm text-neutral-600">탈퇴와 같이 계정을 지웁니다. 되돌릴 수 없습니다.</p>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-neutral-500">{who.userId ? '유저 ID' : '계정 ID'}</label>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submit() }}
              autoFocus
              className={dangerInputCls + ' w-full font-mono'}
            />
            <p className="text-xs text-neutral-500">위 {who.userId ? '유저 ID' : '계정 ID'} 를 그대로 넣습니다.</p>
          </div>
        </div>
      )}
    </ConfirmDialog>
  )
}

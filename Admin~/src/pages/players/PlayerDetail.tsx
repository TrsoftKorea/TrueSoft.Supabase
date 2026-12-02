import { useEffect, useState, useCallback } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Pencil, Check, X, Loader2, Send, Receipt, History, MessagesSquare, Headset, Trash2, Undo2 } from 'lucide-react'
import { callAdmin, NotAuthenticatedError } from '../../lib/api'
import type { ProjectTarget } from '../../lib/projectTarget'
import { useServerName } from '../../lib/serverNames'
import { platformLabel } from '../../lib/platforms'
import { CardHeader, WhiteCard } from '../../components/ui/Card'
import { playerLabel, withPlayer } from '../../components/ui/PlayerLink'
import { EditDialog } from '../../components/ui/EditDialog'
import { areaCls, inputCls, inputCompactCls } from '../../components/ui/Input'
import { formatDateTime, formatKRW, formatBanUntil, toDatetimeLocal } from '../../components/ui/format'
import { PageHeader } from '../../components/ui/PageHeader'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { ErrorBanner } from '../../components/ui/ErrorBanner'
import { Button } from '../../components/ui/Button'
import { Switch } from '../../components/ui/Switch'
import { Tabs } from '../../components/ui/Tabs'
import { InfoList } from '../../components/ui/InfoList'
import UserDataTab from './UserDataTab'
import FriendsTab from './FriendsTab'
import MatchRecordsTab from './MatchRecordsTab'
import MailsTab from './MailsTab'
import CouponsTab from './CouponsTab'
import LegalConsentsCard from './LegalConsentsCard'
import SafetyCard from './SafetyCard'
import { CancelWithdrawalDialog, DeleteAccountDialog, type AccountTarget } from './AccountDialogs'
import { PLAYNANOO_BLOCKED, playnanooReason, usePlaynanoo } from '../../lib/playnanoo'

type Tab = 'info' | 'userData' | 'mails' | 'coupons' | 'friends' | 'matches'

// 인증 서버는 차단 기간 상한이 있어 "영구"는 100년으로 넣는다(서버 admin-api 도 같은 상한으로 자른다).
const PERMANENT_YEARS = 100

function permanentUntil(): string {
  const d = new Date()
  d.setFullYear(d.getFullYear() + PERMANENT_YEARS)
  return d.toISOString()
}

type Profile = {
  account_id: string
  /** 삭제 확인 창이 보이고 입력받는 값. 옛 서버는 돌려주지 않는다 — 그때는 계정 ID 로 대신한다. */
  user_id?: string | null
  display_name: string | null
  is_guest: boolean | null
  platform: string | null
  signup_platform?: string | null
  country_code: string | null
  total_paid_krw: string | number | null
  refund_count: number | null
  refund_krw: string | number | null
  created_at: string | null
  last_activity_at: string | null
  last_sign_in_at: string | null
  withdrawn_at: string | null
  server_code: string | null
}

type BanInfo = {
  bannedUntil: string | null
  banMessage: string | null
  isBanned: boolean
}

function isPermanent(iso: string | null): boolean {
  if (!iso) return false
  const d = new Date(iso)
  // 영구 차단은 지금부터 100년이라 시간이 지나면 남은 기간이 줄어든다 — 50년 넘게 남았으면 영구로 본다.
  return !Number.isNaN(d.getTime()) && d.getFullYear() >= new Date().getFullYear() + 50
}

export default function PlayerDetail({
  target,
  isMaster,
  onUnauthenticated,
  accountId,
  initialName,
  onBack,
}: {
  target: ProjectTarget
  isMaster: boolean
  onUnauthenticated: () => void
  accountId: string
  initialName: string
  onBack: () => void
}) {
  const navigate = useNavigate()
  const serverName = useServerName(target)
  const [tab, setTab] = useState<Tab>('info')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)
  const [ban, setBan] = useState<BanInfo | null>(null)
  // 첫 조회 전에도 "불러오는 중"이어야 한다 — false 로 시작하면 잠깐 "정상"이 보인다.
  const [banLoading, setBanLoading] = useState(true)
  // 차단 정보를 못 읽었으면 "정상"으로 보이면 안 된다 — 차단 중인 플레이어를 정상으로 믿고 다시 차단하게 된다.
  const [banFailed, setBanFailed] = useState(false)

  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState(initialName)
  const [savingName, setSavingName] = useState(false)
  const [banMessage, setBanMessage] = useState('')
  const [banUntilInput, setBanUntilInput] = useState('')
  const [permanent, setPermanent] = useState(false)
  const [applying, setApplying] = useState(false)
  const [askUnban, setAskUnban] = useState(false)
  const [askBan, setAskBan] = useState(false)
  const [banFormOpen, setBanFormOpen] = useState(false)
  const [unbanLoading, setUnbanLoading] = useState(false)
  const [error, setError] = useState('')
  const [banInputError, setBanInputError] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [cancelling, setCancelling] = useState<AccountTarget | null>(null)
  const [deleting, setDeleting] = useState<AccountTarget | null>(null)
  const [deleteQueued, setDeleteQueued] = useState(false)
  const playnanoo = usePlaynanoo(target)

  const report = useCallback(
    (e: unknown, fallback: string) => {
      if (e instanceof NotAuthenticatedError) {
        onUnauthenticated()
        return
      }
      setError(e instanceof Error ? e.message : fallback)
    },
    [onUnauthenticated],
  )

  const reloadProfile = useCallback(async () => {
    setProfileLoading(true)
    try {
      setProfile(await callAdmin<Profile>(target, 'players.profile', { accountId }))
    } catch (e: unknown) {
      report(e, '프로필을 불러오지 못했습니다.')
    } finally {
      setProfileLoading(false)
    }
  }, [target, accountId, report])

  const reloadBan = useCallback(async () => {
    setBanLoading(true)
    setBanFailed(false)
    try {
      setBan(await callAdmin<BanInfo>(target, 'players.banInfo', { accountId }))
    } catch (e: unknown) {
      setBan(null)
      setBanFailed(true)
      report(e, '차단 정보를 불러오지 못했습니다.')
    } finally {
      setBanLoading(false)
    }
  }, [target, accountId, report])

  useEffect(() => {
    void reloadProfile()
    void reloadBan()
  }, [reloadProfile, reloadBan])

  useEffect(() => {
    if (profile?.display_name) setNameDraft(profile.display_name)
  }, [profile?.display_name])

  const handleNameSave = async () => {
    if (!nameDraft.trim() || savingName) return
    setSavingName(true)
    setError('')
    try {
      await callAdmin(target, 'players.setDisplayName', { accountId, displayName: nameDraft.trim() })
      setEditingName(false)
      await reloadProfile()
    } catch (e: unknown) {
      const blocked = playnanooReason(e)
      report(blocked ? new Error(blocked) : e, '닉네임 변경에 실패했습니다.')
    } finally {
      setSavingName(false)
    }
  }

  // 손으로 친 다섯 자리 연도처럼 날짜로 못 바꾸는 값은 toISOString 이 예외를 던져 화면이 깨진다 — 빈 값으로 받고 입력 오류로 알린다.
  const typedUntil = banUntilInput ? new Date(banUntilInput) : null
  const typedValid = !!typedUntil && !Number.isNaN(typedUntil.getTime()) && typedUntil.getFullYear() <= 9999
  const banUntil = permanent ? permanentUntil() : typedValid ? typedUntil.toISOString() : ''

  const requestBan = () => {
    setError('')
    setBanInputError('')
    if (!permanent && banUntilInput && !typedValid) {
      setBanInputError('종료 기한을 날짜로 읽을 수 없습니다. 다시 입력하세요.')
      return
    }
    if (!banUntil) {
      setBanInputError('종료 기한을 입력하거나 영구 차단을 선택하세요.')
      return
    }
    // 지난 시각은 서버가 "차단 없음"으로 받아 성공으로 끝난다 — 차단했다고 믿게 되므로 보내기 전에 막는다.
    if (!permanent && new Date(banUntil).getTime() <= Date.now()) {
      setBanInputError('종료 기한이 이미 지났습니다. 지금 이후 시각을 넣으세요.')
      return
    }
    setDialogError('')
    setBanFormOpen(false)
    setAskBan(true)
  }

  const handleBan = async () => {
    if (!banUntil || applying) return
    setApplying(true)
    setDialogError('')
    try {
      await callAdmin(target, 'players.ban', { accountId, bannedUntil: banUntil, banMessage })
      setAskBan(false)
      setBanMessage('')
      setBanUntilInput('')
      setPermanent(false)
      await reloadBan()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setDialogError(e instanceof Error ? e.message : '차단에 실패했습니다.')
    } finally {
      setApplying(false)
    }
  }

  const confirmUnban = async () => {
    if (applying || unbanLoading) return
    setApplying(true)
    setUnbanLoading(true)
    setDialogError('')
    try {
      await callAdmin(target, 'players.unban', { accountId })
      setAskUnban(false)
      await reloadBan()
    } catch (e: unknown) {
      if (e instanceof NotAuthenticatedError) { onUnauthenticated(); return }
      setDialogError(e instanceof Error ? e.message : '차단 해제에 실패했습니다.')
    } finally {
      setApplying(false)
      setUnbanLoading(false)
    }
  }

  const shownName = profile?.display_name || initialName
  const shownLabel = playerLabel(shownName, accountId)
  const who: AccountTarget = { accountId, userId: profile?.user_id ?? null, name: shownName || null }
  // 삭제 예정 시각이 지난 계정은 게임·웹과 같이 취소할 수 없다.
  const withdrawalPending = !!profile?.withdrawn_at && Date.parse(profile.withdrawn_at) > Date.now()
  const cancelNameEdit = () => {
    setEditingName(false)
    setNameDraft(shownName)
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={shownLabel}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => {
                navigate(withPlayer('/mails/send', accountId, shownName))
              }}
            >
              <Send className="w-3.5 h-3.5" />
              우편 보내기
            </Button>
            {withdrawalPending && (
              <span title={playnanoo ? PLAYNANOO_BLOCKED.withdrawal_cancel_playnanoo : undefined}>
                <Button onClick={() => setCancelling(who)} disabled={playnanoo}>
                  <Undo2 className="w-3.5 h-3.5" />
                  탈퇴 취소
                </Button>
              </span>
            )}
            {isMaster && (
              <span title={playnanoo ? PLAYNANOO_BLOCKED.withdrawal_delete_playnanoo : undefined}>
                <Button variant="dangerOutline" onClick={() => setDeleting(who)} disabled={!profile || playnanoo}>
                  <Trash2 className="w-3.5 h-3.5" />
                  삭제
                </Button>
              </span>
            )}
            <Button onClick={onBack}>
              <ArrowLeft className="w-3.5 h-3.5" />
              플레이어 목록
            </Button>
          </div>
        }
      />

      {deleteQueued && (
        <WhiteCard className="p-4 text-sm text-neutral-700">삭제 시각을 지금으로 적었습니다. 30분 안에 삭제됩니다.</WhiteCard>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          ['info', '기본 정보'],
          ['userData', '플레이어 데이터'],
          ['mails', '받은 우편'],
          ['coupons', '쿠폰 사용'],
          ['friends', '친구'],
          ['matches', '대전 기록'],
        ]}
      />

      {tab === 'userData' ? (
        <UserDataTab
          target={target}
          onUnauthenticated={onUnauthenticated}
          accountId={accountId}
          displayName={shownLabel}
        />
      ) : tab === 'mails' ? (
        <MailsTab target={target} onUnauthenticated={onUnauthenticated} accountId={accountId} />
      ) : tab === 'coupons' ? (
        <CouponsTab target={target} onUnauthenticated={onUnauthenticated} accountId={accountId} />
      ) : tab === 'friends' ? (
        <FriendsTab
          target={target}
          onUnauthenticated={onUnauthenticated}
          accountId={accountId}
        />
      ) : tab === 'matches' ? (
        <MatchRecordsTab
          target={target}
          onUnauthenticated={onUnauthenticated}
          accountId={accountId}
        />
      ) : (
      <>
      <ErrorBanner message={error} onDismiss={() => setError('')} />

      {profileLoading && !profile ? (
        <WhiteCard className="p-10 text-center">
          <Loader2 className="w-6 h-6 animate-spin text-neutral-300 mx-auto" />
        </WhiteCard>
      ) : !profile ? (
        <WhiteCard className="p-5">
          <p className="text-sm text-red-600">
            프로필을 불러오지 못했습니다.{' '}
            <button onClick={() => void reloadProfile()} className="underline hover:text-red-700">다시 불러오기</button>
          </p>
        </WhiteCard>
      ) : (
      <>
      <WhiteCard className="p-5 space-y-3">
        <CardHeader title="기본 정보" description="계정과 접속 기록" />
        {/* 이름 위·값 아래 격자 — 한 줄 양 끝에 두면 넓은 화면에서 이름과 값이 멀어 짝이 안 보인다(2026-10-29 사용자 지적). */}
        <InfoList className="gap-y-4" items={[
          { label: '닉네임', value: editingName ? (
            <div className="flex items-center gap-2">
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleNameSave()
                  else if (e.key === 'Escape') cancelNameEdit()
                }}
                autoFocus
                className={`${inputCompactCls} w-full min-w-0`}
              />
              {/* 줄 안 편집 확인·취소 — 아이템 카탈로그·우편 분류와 같은 꼴 */}
              <button
                onClick={() => void handleNameSave()}
                disabled={savingName || !nameDraft.trim()}
                className="text-emerald-600 hover:text-emerald-700 disabled:opacity-50"
                aria-label="저장"
                title="저장"
              >
                {savingName ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              </button>
              <button
                onClick={cancelNameEdit}
                disabled={savingName}
                className="text-neutral-400 hover:text-neutral-700 disabled:opacity-50"
                aria-label="취소"
                title="취소"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span>{shownLabel}</span>
              <button
                onClick={() => setEditingName(true)}
                disabled={playnanoo}
                className="text-neutral-400 hover:text-[#1677ff] disabled:opacity-40 disabled:hover:text-neutral-400"
                aria-label="닉네임 수정"
                title={playnanoo ? PLAYNANOO_BLOCKED.display_name_playnanoo : '닉네임 수정'}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          ) },
          { label: '계정 ID', value: <span className="font-mono text-xs break-all">{accountId}</span> },
          { label: '서버', value: serverName(profile.server_code) },
          { label: '탈퇴', value: withdrawalText(profile.withdrawn_at) },
          { label: '가입 플랫폼', value: platformLabel(profile.signup_platform) || '알 수 없음' },
          { label: '최근 플랫폼', value: platformLabel(profile.platform) || null },
          { label: '국가', value: profile.country_code },
          { label: '마지막 로그인', value: profile.last_sign_in_at ? formatDateTime(profile.last_sign_in_at) : null },
          { label: '마지막 활동', value: profile.last_activity_at ? formatDateTime(profile.last_activity_at) : null },
        ]} />
      </WhiteCard>

      <LegalConsentsCard target={target} accountId={accountId} onUnauthenticated={onUnauthenticated} />

      <WhiteCard className="p-5 space-y-3">
        <CardHeader title="결제 정보" description="누적 결제와 환불" />
        <InfoList items={[
          { label: '총 결제금액', value: formatKRW(profile.total_paid_krw ?? null) },
          { label: '환불 건수', value: `${profile.refund_count ?? 0}건`, ...(profile.refund_count ? { tone: 'danger' as const } : {}) },
          { label: '환불 금액', value: formatKRW(profile.refund_krw ?? 0), ...(profile.refund_count ? { tone: 'danger' as const } : {}) },
        ]} />
      </WhiteCard>

      <SafetyCard target={target} accountId={accountId} name={shownName || null} onUnauthenticated={onUnauthenticated} />

      <WhiteCard className="p-5 space-y-3">
        <CardHeader title="관련 기록" description="이 플레이어의 기록을 해당 화면에서 봅니다." />
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => navigate(withPlayer('/purchases', accountId, shownName))}><Receipt className="w-3.5 h-3.5" />구매 내역</Button>
          <Button onClick={() => navigate(withPlayer('/data-logs', accountId, shownName))}><History className="w-3.5 h-3.5" />데이터 로그</Button>
          <Button onClick={() => navigate(withPlayer('/chat', accountId, shownName))}><MessagesSquare className="w-3.5 h-3.5" />채팅 관리</Button>
          <Button onClick={() => navigate(withPlayer('/support', accountId, shownName))}><Headset className="w-3.5 h-3.5" />고객센터</Button>
        </div>
      </WhiteCard>
      </>
      )}

      <WhiteCard className="p-5 space-y-3">
        <CardHeader
          title="차단 정보"
          description="게임 접속 차단 여부와 차단 메시지"
          actions={!ban ? null : ban.isBanned ? (
            <Button variant="primary" onClick={() => { setDialogError(''); setAskUnban(true) }} disabled={applying || unbanLoading}>
              차단 해제
            </Button>
          ) : (
            <Button variant="primary" onClick={() => { setBanInputError(''); setBanFormOpen(true) }} disabled={applying}>
              차단
            </Button>
          )}
        />
        {banFailed || (!banLoading && !ban) ? (
          <p className="text-sm text-red-600">
            차단 상태를 확인하지 못했습니다.{' '}
            <button onClick={() => void reloadBan()} className="underline hover:text-red-700">다시 확인</button>
          </p>
        ) : (
          <InfoList items={!ban ? [
            { label: '상태', value: '…' },
            { label: '종료 기한', value: '…' },
            { label: '차단 메시지', value: '…', wide: true },
          ] : ban.isBanned ? [
            { label: '상태', value: isPermanent(ban.bannedUntil) ? '영구 차단' : '차단', tone: 'danger' },
            { label: '종료 기한', value: ban.bannedUntil && !isPermanent(ban.bannedUntil) ? formatBanUntil(ban.bannedUntil) : null },
            { label: '차단 메시지', value: ban.banMessage?.trim() ? <span className="whitespace-pre-wrap">{ban.banMessage}</span> : null, wide: true },
          ] : [
            // 정상이면 기한·메시지는 비어 있는 게 아니라 해당이 없다 — 칸을 남기지 않는다.
            { label: '상태', value: <span className="text-emerald-600 font-medium">정상</span> },
          ]} />
        )}
      </WhiteCard>
      </>
      )}

      {banFormOpen && (
        <EditDialog
          title="플레이어 차단"
          description={shownName || accountId.slice(0, 8)}
          onClose={() => setBanFormOpen(false)}
          footer={(
            <>
              <Button variant="outline" onClick={() => setBanFormOpen(false)}>취소</Button>
              <Button variant="primary" onClick={requestBan}>차단</Button>
            </>
          )}
        >
          <div className="flex flex-wrap items-end gap-6">
            <div className="w-64">
              <label className="block text-xs text-neutral-500 mb-1">종료 기한</label>
              <input
                type="datetime-local"
                value={banUntilInput}
                min={toDatetimeLocal(new Date().toISOString())}
                max="9999-12-31T23:59"
                onChange={(e) => { setBanUntilInput(e.target.value); setBanInputError('') }}
                disabled={permanent}
                className={inputCls + ' w-full disabled:bg-neutral-100 disabled:text-neutral-400'}
              />
            </div>
            <div className="flex items-center gap-2 pb-1.5">
              <span className="text-xs text-neutral-500">영구 차단</span>
              <Switch value={permanent} onChange={(v) => { setPermanent(v); setBanInputError('') }} />
            </div>
          </div>
          {banInputError && <p className="text-xs text-red-600">{banInputError}</p>}
          <div>
            <label className="block text-xs text-neutral-500 mb-1">차단 메시지</label>
            <textarea
              value={banMessage}
              onChange={(e) => setBanMessage(e.target.value)}
              rows={4}
              className={areaCls + ' w-full'}
            />
            <p className="mt-1 text-xs text-neutral-400">차단된 플레이어가 게임에서 보게 됩니다.</p>
          </div>
        </EditDialog>
      )}

      {/* 입력 창 위에 겹치지 않게 확인 창을 띄울 때 입력 창을 닫고, 취소하면 넣던 값 그대로 다시 연다. */}
      <ConfirmDialog
        open={askBan}
        title="플레이어 차단"
        confirmLabel="차단"
        danger
        busy={applying}
        error={askBan ? dialogError : ''}
        onConfirm={() => void handleBan()}
        onCancel={() => { setAskBan(false); setBanFormOpen(true) }}
        description="차단하면 바로 접속이 끊기고 기한까지 다시 들어올 수 없습니다."
      >
        <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm space-y-1">
          <div className="text-neutral-800">{shownLabel}</div>
          <div className="text-xs text-neutral-500 font-mono">{accountId.slice(0, 8)}</div>
          <div className="text-xs text-neutral-500">
            {permanent ? '영구 차단' : `${formatBanUntil(banUntil)}까지`}
          </div>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={askUnban}
        title="차단 해제"
        confirmLabel="차단 해제"
        busy={applying || unbanLoading}
        error={askUnban ? dialogError : ''}
        onConfirm={() => void confirmUnban()}
        onCancel={() => setAskUnban(false)}
        description="바로 다시 접속할 수 있게 됩니다. 필요하면 다시 차단할 수 있습니다."
      >
        <div className="rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm">
          <div className="text-neutral-800">{shownLabel}</div>
          <div className="text-xs text-neutral-500 mt-1 font-mono">{accountId.slice(0, 8)}</div>
        </div>
      </ConfirmDialog>

      <CancelWithdrawalDialog
        target={target}
        who={cancelling}
        onUnauthenticated={onUnauthenticated}
        onClose={() => setCancelling(null)}
        onDone={() => { setCancelling(null); void reloadProfile() }}
      />
      <DeleteAccountDialog
        target={target}
        who={deleting}
        onUnauthenticated={onUnauthenticated}
        onClose={() => setDeleting(null)}
        onDone={(deleted) => {
          setDeleting(null)
          // 지워졌으면 이 화면에 남을 것이 없다. 정리 작업으로 넘어갔으면 시각만 바뀐 프로필을 다시 보인다.
          if (deleted) onBack()
          else { setDeleteQueued(true); void reloadProfile() }
        }}
      />
    </div>
  )
}

function withdrawalText(withdrawnAt: string | null): ReactNode {
  if (!withdrawnAt) return null
  return new Date(withdrawnAt).getTime() > Date.now()
    ? <span className="text-red-600 font-medium">탈퇴 예약<span className="block text-xs font-normal whitespace-nowrap">{formatDateTime(withdrawnAt)}에 삭제</span></span>
    : <span className="text-red-600 font-medium">탈퇴 처리 대기<span className="block text-xs font-normal">곧 삭제</span></span>
}

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { WhiteCard, CardHeader } from '../components/ui/Card'
import { Button } from '../components/ui/Button'
import { ErrorBanner } from '../components/ui/ErrorBanner'
import { Tags } from '../components/ui/StatusText'
import { emailOf, getHubToken } from '../lib/googleAuth'
import { postOAuth } from '../lib/aiConnect'
import Login from './Login'
import { AI_APPROVAL_LABEL } from '../../supabase/functions/admin-api/ai-actions'

// 동의 화면에 보이는 범위. 실제로 막는 것은 서버(admin-api/ai-actions.ts)다 — 바로 바꾸는 것(AI_CHANGE)·할 수 없는 것을
// 바꾸면 이 글도 맞춘다. 승인 대기 목록은 그 파일의 이름표를 그대로 쓴다.
const CAN_CHANGE = [
  '우편 설정', '친구 설정', '매치 로비 설정', '원격 설정', '데이터 구조', '아이템 카탈로그',
  '자주 묻는 질문 순서', '문의 분류', '신고 상태',
]
const CAN_APPROVE = Object.values(AI_APPROVAL_LABEL)
const CANNOT = ['게시', '쿠폰 수정', '차단', '초기화', '되돌리기', '점검', '권한', '서비스 연결 키']

/**
 * AI 연결 동의 화면(/oauth/authorize). Claude 같은 AI 앱이 운영자를 이리로 보낸다.
 * 콘솔 로그인을 그대로 쓰고(구글·비밀번호·임시 비밀번호 바꾸기), 로그인한 뒤 허용하면 앱으로 돌아간다.
 * 이 주소는 콘솔 안쪽 화면과 따로 그린다(main.tsx) — 프로젝트를 고르지 않아도 된다.
 */
export default function OAuthAuthorize() {
  const [query] = useState(() => Object.fromEntries(new URLSearchParams(window.location.search)))
  const [clientName, setClientName] = useState<string | null>(null)
  const [checkError, setCheckError] = useState('')
  const [hubToken, setHubToken] = useState(getHubToken)
  const [triedLogin, setTriedLogin] = useState(false)
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    postOAuth<{ clientName: string }>('client', query)
      .then((r) => setClientName(r.clientName || 'AI 앱'))
      .catch((e: unknown) => setCheckError(e instanceof Error ? e.message : '연결 요청을 확인하지 못했습니다.'))
  }, [query])

  const decide = async (allow: boolean) => {
    setBusy(allow ? 'allow' : 'deny')
    setError('')
    try {
      const { redirect } = await postOAuth<{ redirect: string }>('approve', { ...query, ...(allow ? { hubToken } : { deny: true }) })
      window.location.assign(redirect)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '처리하지 못했습니다.')
      setBusy(null)
    }
  }

  if (checkError) {
    return (
      <Frame>
        <CardHeader title="AI 연결" />
        <p className="mt-3 text-sm text-red-600">{checkError}</p>
      </Frame>
    )
  }
  if (clientName === null) {
    return (
      <Frame>
        <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-neutral-400" /></div>
      </Frame>
    )
  }
  // 로그인하면 초대 표(hubToken)가 생긴다. 구글로 들어왔지만 트루베이스에 초대되지 않았으면 표가 없다.
  if (!hubToken) {
    if (triedLogin) {
      return (
        <Frame>
          <CardHeader title="AI 연결" />
          <p className="mt-3 text-sm text-neutral-700">트루베이스에 초대된 계정만 AI 를 연결할 수 있습니다. 마스터에게 초대를 요청해 주세요.</p>
        </Frame>
      )
    }
    return <Login onSignedIn={() => { setHubToken(getHubToken()); setTriedLogin(true) }} />
  }

  return (
    <Frame>
      <CardHeader title={`${clientName} 연결`} description={emailOf(hubToken)} />
      <div className="mt-5 space-y-4 text-sm">
        <div>
          <div className="text-xs text-neutral-500">볼 수 있는 것</div>
          <p className="mt-1.5 text-neutral-900">비밀값을 뺀 콘솔의 모든 화면</p>
        </div>
        <div>
          <div className="text-xs text-neutral-500">바꿀 수 있는 것</div>
          <div className="mt-1.5"><Tags items={CAN_CHANGE} wrap /></div>
        </div>
        <div>
          <div className="text-xs text-neutral-500">운영자 승인 뒤 실행되는 것</div>
          <div className="mt-1.5"><Tags items={CAN_APPROVE} wrap /></div>
        </div>
        <div>
          <div className="text-xs text-neutral-500">할 수 없는 것</div>
          <div className="mt-1.5"><Tags items={CANNOT} wrap /></div>
        </div>
        <p className="text-xs text-neutral-500">원격 설정과 데이터 구조는 게시 대기로만 올라갑니다. 승인할 요청은 「AI 승인 대기」에 쌓입니다. 바꾼 일은 운영 기록에 AI 로 남습니다.</p>
      </div>
      {error && <div className="mt-4"><ErrorBanner message={error} onDismiss={() => setError('')} /></div>}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="outline" onClick={() => void decide(false)} disabled={busy !== null}>
          {busy === 'deny' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}거부
        </Button>
        <Button variant="primary" onClick={() => void decide(true)} disabled={busy !== null}>
          {busy === 'allow' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}허용
        </Button>
      </div>
    </Frame>
  )
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-night">
      <WhiteCard className="w-full max-w-md p-6">{children}</WhiteCard>
    </div>
  )
}

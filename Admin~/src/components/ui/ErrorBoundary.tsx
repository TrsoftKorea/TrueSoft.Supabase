import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { AlertCircle, RotateCw } from 'lucide-react'
import { Button } from './Button'

/**
 * 화면을 그리다 예외가 나도 콘솔 전체가 흰 화면이 되지 않게 받는 경계 — 그 자리에 알림과 다시 시도 버튼을 둔다.
 * resetKey 가 바뀌면(다른 메뉴로 옮기면) 저절로 다시 그린다.
 */
class Boundary extends Component<{ resetKey: string; whole: boolean; children: ReactNode }, { error: Error | null; key: string }> {
  state: { error: Error | null; key: string } = { error: null, key: this.props.resetKey }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  static getDerivedStateFromProps(props: { resetKey: string }, state: { error: Error | null; key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[화면 오류]', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className={this.props.whole ? 'min-h-screen flex items-center justify-center p-6' : ''}>
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 space-y-3 max-w-xl">
          <p className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>이 화면을 그리지 못했습니다. 다시 시도해도 같으면 관리자에게 알려 주세요.</span>
          </p>
          <Button
            size="compact"
            onClick={() => (this.props.whole ? window.location.reload() : this.setState({ error: null }))}
          >
            <RotateCw className="w-4 h-4" />다시 시도
          </Button>
        </div>
      </div>
    )
  }
}

/** 메뉴 안쪽 화면 자리 — 다른 메뉴로 옮기면 풀린다. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return <Boundary resetKey={pathname} whole={false}>{children}</Boundary>
}

/** 맨 바깥 — 메뉴까지 깨졌을 때. 다시 시도는 새로고침. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <Boundary resetKey="" whole>{children}</Boundary>
}

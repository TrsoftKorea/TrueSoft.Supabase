import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AppErrorBoundary } from './components/ui/ErrorBoundary'
import OAuthAuthorize from './pages/OAuthAuthorize'
import './index.css'

const root = document.getElementById('root')
if (!root) throw new Error('#root 없음')

// AI 연결 동의 화면은 콘솔 안쪽(프로젝트 고르기·메뉴)과 따로 그린다.
const isAuthorize = window.location.pathname === '/oauth/authorize'

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AppErrorBoundary>{isAuthorize ? <OAuthAuthorize /> : <App />}</AppErrorBoundary>
    </BrowserRouter>
  </StrictMode>,
)

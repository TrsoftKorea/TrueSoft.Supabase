import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { createApi, listGames, type Game, type SupportApi } from './api'

async function start() {
  const params = new URLSearchParams(location.search)
  let api: SupportApi | null = null
  // 게임을 고르지 않고 들어오면(?p= 없음) 게임 목록을 보인다. 잘못된 ?p= 는 그대로 "주소가 올바르지 않음".
  let games: (() => Promise<Game[]>) | undefined
  if (__MOCK__ && params.get('mock') === '1') {
    const mock = await import('./mock')
    if (params.get('games') === '1') games = mock.mockGames
    else api = mock.createMockApi()
  } else {
    api = createApi()
    if (!api && !params.has('p')) games = listGames
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App api={api} games={games} />
    </StrictMode>,
  )
}

void start()

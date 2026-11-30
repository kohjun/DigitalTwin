import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.tsx'
import { BRAND } from './brand.ts'
import './styles.css'

document.title = `${BRAND} · 3D 실내 공간 투어`

const root = document.getElementById('root')
if (!root) throw new Error('#root 요소가 없습니다')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

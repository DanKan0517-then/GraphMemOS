import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'framer-motion'
import App from './App'
import { StoreProvider } from './lib/store'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </StoreProvider>
  </StrictMode>,
)

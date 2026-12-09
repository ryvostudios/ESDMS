import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { loadWebBranding } from './modules/cms/web-branding.js'
import { initPwaState } from './shared/pwa/pwa-state.js'

// Before the first render: the browser's install prompt fires early, once.
initPwaState()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

void loadWebBranding()
void import('./shared/pwa/register-sw.js')

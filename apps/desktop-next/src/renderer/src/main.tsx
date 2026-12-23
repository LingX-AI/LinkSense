import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { App } from './App'
import { BrowserWorkspaceProvider } from './BrowserWorkspace'
import { ErrorBoundary } from './ErrorBoundary'
import './i18n'
import './styles.css'
import './tailwind.css'

function RenderCrash() {
  const { t } = useTranslation()
  return (
    <div className="render-crash" role="alert">
      <strong>{t('renderError.title')}</strong>
      <p>{t('renderError.description')}</p>
      <button type="button" className="btn" onClick={() => window.location.reload()}>
        {t('renderError.reload')}
      </button>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallback={<RenderCrash />}>
      <BrowserWorkspaceProvider>
        <App />
      </BrowserWorkspaceProvider>
    </ErrorBoundary>
  </StrictMode>,
)
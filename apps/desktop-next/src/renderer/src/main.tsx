import { StrictMode } from 'react'
import { MotionConfig } from 'motion/react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { App } from './App'
import { BrowserWorkspaceProvider } from './BrowserWorkspace'
import { TranscriptViewProvider } from './TranscriptViewContext'
import { ErrorBoundary } from './ErrorBoundary'
import './i18n'
import './styles.css'
import './tailwind.css'
import { Button } from '@/components/ui/button'

function RenderCrash() {
  const { t } = useTranslation()
  return (
    <div className="render-crash flex flex-col items-start gap-2.5 p-6 text-muted min-h-screen justify-center bg-canvas [&_strong]:text-ink" role="alert">
      <strong>{t('renderError.title')}</strong>
      <p>{t('renderError.description')}</p>
      <Button type="button" onClick={() => window.location.reload()}>
        {t('renderError.reload')}
      </Button>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <ErrorBoundary fallback={<RenderCrash />}>
        <BrowserWorkspaceProvider>
          <TranscriptViewProvider>
            <App />
          </TranscriptViewProvider>
        </BrowserWorkspaceProvider>
      </ErrorBoundary>
    </MotionConfig>
  </StrictMode>,
)
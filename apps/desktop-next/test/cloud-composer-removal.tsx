import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/renderer/src/styles.css'
import '../src/renderer/src/tailwind.css'
import '../src/renderer/src/i18n'
import { DesktopTitlebar } from '../src/renderer/src/DesktopTitlebar'
import { CloudComposer } from '../src/renderer/src/CloudComposer'

const file = { id: 'item', path: null, name: 'report.txt', size: 12, mimeType: 'text/plain',
  state: 'uploaded' as const, fileId: 'staged' }

function Example() {
  const [sends, setSends] = useState(0)
  const [attempts, setAttempts] = useState(0)
  const [uploaded, setUploaded] = useState(true)
  const [pending, setPending] = useState<(() => void) | null>(null)

  return <>
    <DesktopTitlebar title="My resources" sidebarOpen onOpenSidebar={() => {}} pageHeading />
    <CloudComposer
      value="draft" busy={false} cancelling={false} disabledReason={null}
      placeholder="" attachments={uploaded ? [file] : []} resources={[]}
      onResourcesChange={() => {}} resourcePickerAvailable={false} canSteer={false}
      onChange={() => {}} onAddFiles={() => {}} onSend={async () => { setSends(count => count + 1); return false }} onCancel={() => {}}
      onRemoveAttachment={async () => {
        setAttempts(count => count + 1)
        await new Promise<void>(resolve => setPending(() => resolve))
        setPending(null)
        // CloudWorkspace keeps the row on failure, then drops it on a successful retry.
        if (attempts > 0) setUploaded(false)
      }}
    />
    <output id="sends">{sends}</output>
    <output id="attempts">{attempts}</output>
    {pending && <button id="finish" onClick={pending}>Finish</button>}
  </>
}

createRoot(document.body.appendChild(document.createElement('div'))).render(<Example />)

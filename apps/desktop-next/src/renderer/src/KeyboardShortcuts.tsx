import { useEffect, useEffectEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Keyboard, X } from 'lucide-react'
import { workspaceShortcut } from './workspaceShortcuts'
import { IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

const menuKeys = { model: 'I', effort: 'E', permission: 'M', review: 'D' }

export function KeyboardShortcuts({ onCycle }: { onCycle: (direction: 1 | -1) => void }) {
  const { t } = useTranslation()
  const title = useId()
  const [open, setOpen] = useState(false)
  const modifier = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'
  const shortcuts = [
    [t('nav.newChat'), modifier, 'N'],
    [t('commands.commandPalette'), modifier, 'K'],
    [t('commands.commandPalette'), modifier, 'Shift', 'P'],
    [t('quickOpen.label'), modifier, 'P'],
    [t('nav.settings'), modifier, ','],
    [t('commands.toggleSidebar'), modifier, 'B'],
    [t('transcriptView.shortcutLabel'), 'Ctrl', 'O'],
    [t('rewind.openAction'), 'Esc', 'Esc'],
    [t('workspace.cycle'), 'Ctrl Tab', 'Ctrl Shift Tab'],
    [t('chat.model.pick'), modifier, 'Shift', menuKeys.model],
    [t('chat.model.effort'), modifier, 'Shift', menuKeys.effort],
    [t('start.permissionLabel'), modifier, 'Shift', menuKeys.permission],
    [t('workspace.reviewTitle'), modifier, 'Shift', menuKeys.review],
    [t('runningMessages.steer'), 'Ctrl', 'Enter'],
    [t('workspace.stop'), 'Esc'],
    [t('workspace.shortcuts'), modifier, '/'],
  ]
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    const action = workspaceShortcut(event)
    if (!action || document.querySelector('[data-slot="dialog-content"], [aria-modal=true]')) return
    if (action === 'help') {
      event.preventDefault()
      setOpen(true)
      return
    }
    if (action === 'previous' || action === 'next' || action === 'stop') {
      if (document.querySelector('[role=menu], [data-popup-open]:not([data-slot="tooltip-trigger"]), .inline-editor')) return
      if (action === 'stop') {
        const stop = document.querySelector<HTMLButtonElement>('main:not([inert]) button:enabled[aria-keyshortcuts="Escape"]')
        if (!stop?.getClientRects().length) return
        event.preventDefault()
        stop.click()
        return
      }
      event.preventDefault()
      onCycle(action === 'next' ? 1 : -1)
      return
    }
    // Activate the same mounted control as a click, with its existing capability checks.
    const button = document.querySelector<HTMLButtonElement>(
      `main:not([inert]) button:enabled[aria-keyshortcuts~="Control+Shift+${menuKeys[action]}"]`,
    )
    if (!button || !button.getClientRects().length) return
    event.preventDefault()
    if (action !== 'effort' || button.ariaExpanded !== 'true') {
      button.focus({ preventScroll: true })
      button.click()
    }
    if (action === 'effort') {
      // Target only this composer's popover, including when it was already open.
      requestAnimationFrame(() => {
        const id = button.getAttribute('aria-controls')
        if (!id || button.ariaExpanded !== 'true') return
        const effort = document.getElementById(id)?.querySelector<HTMLButtonElement>('.mp-effort-trigger:enabled')
        if (!effort || effort.ariaExpanded === 'true') return
        effort.focus({ preventScroll: true })
        effort.click()
      })
    }
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => handleKey(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <IconButton type="button" aria-label={t('workspace.shortcuts')}
        aria-keyshortcuts="Meta+/ Control+/" onClick={() => setOpen(true)}>
        <Keyboard size={16} aria-hidden="true" />
      </IconButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          bare
          showCloseButton={false}
          aria-labelledby={title}
          overlayClassName="bg-[rgb(12_26_55_/_22%)]"
          className="shortcut-sheet z-50 fixed inset-0 m-auto"
        >
          <header>
            <h2 id={title}>{t('workspace.shortcuts')}</h2>
            <IconButton type="button" aria-label={t('chat.dismiss')} onClick={() => setOpen(false)}>
              <X size={16} />
            </IconButton>
          </header>
          <dl>
            {shortcuts.map(([label, ...keys]) => (
              <div key={keys.join(' ')}>
                <dt>{label}</dt>
                <dd>{keys.map((key, index) => <kbd key={`${key}-${index}`}>{key}</kbd>)}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </>
  )
}

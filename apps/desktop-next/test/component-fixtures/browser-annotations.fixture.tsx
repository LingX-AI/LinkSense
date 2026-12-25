import type { ReactNode } from 'react'
import { BrowserAnnotations } from '../../src/renderer/src/BrowserAnnotations'
import type { BrowserAnnotationDraft } from '../../src/shared/in-app-browser'

const annotations: BrowserAnnotationDraft[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    number: 1,
    kind: 'element',
    label: 'button.primary',
    note: 'Make this button taller and keep the label aligned with the icon.',
    url: 'http://localhost:5173/settings',
    pageTitle: 'Settings',
    selector: 'main > form > button.primary',
    element: '<button class="primary" type="button">Save changes</button>',
    context: {
      styles: {
        display: 'inline-flex', color: 'rgb(255, 255, 255)', 'background-color': 'rgb(37, 99, 235)',
        'font-size': '14px', 'font-weight': '600', 'border-radius': '8px', padding: '0 14px',
      },
      ancestors: ['<form class="settings-form">', '<main class="settings-page">'],
      siblings: ['<button class="secondary">Cancel</button>'],
    },
    rect: { x: 420, y: 220, width: 144, height: 34 },
    viewport: { width: 1280, height: 800 },
    included: true,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    number: 2,
    kind: 'text',
    label: 'Settings heading',
    note: 'Use sentence case.',
    text: 'Account preferences',
    url: 'http://localhost:5173/settings',
    pageTitle: 'Settings',
    rect: { x: 120, y: 88, width: 210, height: 32 },
    viewport: { width: 1280, height: 800 },
    included: false,
  },
]

export default {
  name: 'Browser annotations',
  widths: [720, 390, 320],
  render(): ReactNode {
    return (
      <BrowserAnnotations
        annotations={annotations}
        onUpdateNote={() => undefined}
        onRemove={() => undefined}
        onSetIncluded={() => undefined}
      />
    )
  },
}
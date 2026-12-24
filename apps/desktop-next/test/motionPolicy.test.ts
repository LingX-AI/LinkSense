import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { motionTransition } from '../src/renderer/src/lib/motion.ts'

const source = (path: string) => readFileSync(new URL('../src/renderer/src/' + path, import.meta.url), 'utf8')

test('shared motion timings stay short and input-safe', () => {
  for (const key of ['fast', 'base', 'slow'] as const) {
    const transition = motionTransition[key] as { duration: number }
    assert.ok(transition.duration > 0 && transition.duration <= 0.2, `${key} duration ${transition.duration}s`)
  }
  const spring = motionTransition.spring as { visualDuration: number; bounce: number }
  assert.ok(spring.visualDuration > 0 && spring.visualDuration <= 0.25)
  assert.ok(spring.bounce >= 0 && spring.bounce <= 0.15)
})

test('renderer honors reduced motion at the root and in CSS-only indicators', () => {
  assert.match(source('main.tsx'), /<MotionConfig\s+reducedMotion="user">/)
  const styleguide = readFileSync(new URL('../STYLEGUIDE.md', import.meta.url), 'utf8')
  assert.match(styleguide, /## Motion/)
  assert.match(styleguide, /MotionConfig reducedMotion="user"/)
  assert.match(styleguide, /scroll-fade-x\/y/)
})

test('phase 2/3 motion stays scoped to purposeful surfaces', () => {
  assert.match(source('MarkdownBlocks.tsx'), /CodeBlock as UiCodeBlock/)
  assert.match(source('MarkdownBlocks.tsx'), /HighlightedCodeNodes/)
  assert.match(source('ChangeReview.tsx'), /CodeBlockCopyButton/)
  assert.match(source('PreviewTabs.tsx'), /layoutId=/)
  assert.match(source('ComposerInput.tsx'), /ComposerDragOverlay/)
  assert.match(source('ComposerInput.tsx'), /AnimatePresence/)
  assert.match(source('CloudComposer.tsx'), /ComposerDragOverlay/)
  assert.match(source('TaskWelcome.tsx'), /motion\.div/)
  assert.match(source('PermissionCard.tsx'), /scroll-fade-y/)
  assert.match(source('ElicitationCard.tsx'), /shimmer/)
  assert.match(source('ProjectDirectory.tsx'), /motion\.div/)
})

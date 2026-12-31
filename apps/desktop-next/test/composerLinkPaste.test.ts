import assert from 'node:assert/strict'
import test from 'node:test'

import {
  markdownInlineLink,
  parseInlineMarkdownLinks,
  rebuildPastedLinks,
  safeComposerLinkHref,
} from '../src/renderer/src/composerLinkPaste.ts'

test('accepts only safe web and email destinations', () => {
  assert.equal(safeComposerLinkHref('https://example.com/docs'), 'https://example.com/docs')
  assert.equal(safeComposerLinkHref('http://example.com'), 'http://example.com')
  assert.equal(safeComposerLinkHref('mailto:hello@example.com'), 'mailto:hello@example.com')
  assert.equal(safeComposerLinkHref('javascript:alert(1)'), null)
  assert.equal(safeComposerLinkHref('file:///etc/passwd'), null)
  assert.equal(safeComposerLinkHref('relative/path'), null)
})

test('restores links from aligned plain text while keeping surrounding content', () => {
  const plain = 'Read the guide and email us.'
  const rebuilt = rebuildPastedLinks(plain, [
    { label: 'the guide', url: 'https://example.com/docs' },
    { label: 'email us', url: 'mailto:hello@example.com' },
  ], plain)
  assert.equal(
    rebuilt,
    'Read [the guide](https://example.com/docs) and [email us](mailto:hello@example.com).',
  )
})

test('falls back when HTML visible text does not align with plain text', () => {
  const plain = 'Read the guide.'
  assert.equal(rebuildPastedLinks(plain, [
    { label: 'the guide', url: 'https://example.com/docs' },
  ], 'Read a different guide.'), null)
})

test('keeps skipped link labels and converts later links in order', () => {
  const plain = 'first second'
  assert.equal(rebuildPastedLinks(plain, [
    { label: 'first', url: null },
    { label: 'second', url: 'https://example.com/second' },
  ], plain), 'first [second](https://example.com/second)')
})

test('keeps image syntax and escaped link openers literal', () => {
  const plain = '![alt](https://img.example/a.png) \\[raw](https://raw.example) docs'
  assert.equal(rebuildPastedLinks(plain, [
    { label: 'alt', url: 'https://img.example/a.png' },
    { label: 'raw', url: 'https://raw.example' },
    { label: 'docs', url: 'https://docs.example' },
  ], plain), '![alt](https://img.example/a.png) \\[raw](https://raw.example) [docs](https://docs.example)')
  assert.equal(rebuildPastedLinks('![alt](https://img.example/a.png)', [
    { label: 'alt', url: 'https://img.example/a.png' },
  ], '![alt](https://img.example/a.png)'), null)
})

test('formats labels and URLs safely', () => {
  assert.equal(markdownInlineLink('A [bracket] label', 'https://example.com/a_(b)'),
    '[A \\[bracket\\] label](<https://example.com/a_(b)>)')
  assert.equal(markdownInlineLink('docs', 'https://example.com/docs'), '[docs](https://example.com/docs)')
  assert.equal(markdownInlineLink('unsafe', 'javascript:alert(1)'), 'unsafe')
})

test('matches labels across line breaks in plain text', () => {
  const plain = 'Read the\nguide now'
  assert.equal(rebuildPastedLinks(plain, [
    { label: 'Read the guide', url: 'https://example.com/docs' },
  ], plain), '[Read the guide](https://example.com/docs) now')
})

test('parses safe inline Markdown links for sent user messages', () => {
  const text = 'See [the guide](https://example.com/a_(b)) or [mail](mailto:hi@example.com).'
  const first = text.indexOf('[the guide]')
  const second = text.indexOf('[mail]')
  assert.deepEqual(parseInlineMarkdownLinks(text), [
    { start: first, end: first + '[the guide](https://example.com/a_(b))'.length, label: 'the guide', url: 'https://example.com/a_(b)' },
    { start: second, end: second + '[mail](mailto:hi@example.com)'.length, label: 'mail', url: 'mailto:hi@example.com' },
  ])
})

test('ignores links in code, escapes, images and unsafe destinations', () => {
  const text = [
    '`[code](https://example.com/code)`',
    '\\[escaped](https://example.com/escaped)',
    '![image](https://example.com/image.png)',
    '[bad](javascript:alert(1))',
    '[ok](<https://example.com/a b>)',
  ].join(' ')
  assert.deepEqual(parseInlineMarkdownLinks(text), [
    { start: text.indexOf('[ok]'), end: text.length, label: 'ok', url: 'https://example.com/a%20b' },
  ])
})

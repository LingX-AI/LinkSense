import assert from 'node:assert/strict'
import test from 'node:test'

import {
  proseHtml,
  prosePlainText,
  safeProseHref,
  type ProseElementNode,
  type ProseNode,
} from '../src/renderer/src/proseClipboard.ts'

const text = (value: string): ProseNode => ({ type: 'text', text: value })
const element = (
  tag: string,
  children: ProseNode[] = [],
  extra: Partial<ProseElementNode> = {},
): ProseElementNode => ({ type: 'element', tag, children, ...extra })

test('allows only portable link schemes for copied prose', () => {
  assert.equal(safeProseHref('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(safeProseHref('mailto:hi@example.com'), 'mailto:hi@example.com')
  assert.equal(safeProseHref(' tel:+8613800000000 '), 'tel:+8613800000000')
  assert.equal(safeProseHref('javascript:alert(1)'), null)
  assert.equal(safeProseHref('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(safeProseHref('file:///etc/passwd'), null)
  assert.equal(safeProseHref('https://example.com/\nnext'), null)
  assert.equal(safeProseHref(''), null)
})

test('serializes headings, paragraphs, emphasis and links into clean semantic HTML', () => {
  const nodes: ProseNode[] = [
    element('h2', [text('Summary')]),
    element('p', [
      text('Read '),
      element('strong', [text('this')]),
      text(' and '),
      element('a', [text('docs')], { href: 'https://example.com/docs' }),
      text(' & more.'),
    ]),
  ]
  assert.equal(
    proseHtml(nodes),
    '<h2>Summary</h2>\n<p>Read <strong>this</strong> and <a href="https://example.com/docs">docs</a> &amp; more.</p>',
  )
  assert.equal(prosePlainText(nodes), 'Summary\n\nRead this and docs (https://example.com/docs) & more.')
})

test('serializes lists with nested items and ordered starts', () => {
  const nodes: ProseNode[] = [
    element('ol', [
      element('li', [element('p', [text('First')])]),
      element('li', [
        element('p', [text('Second')]),
        element('ul', [element('li', [text('Nested')])]),
      ]),
    ], { orderedStart: 3 }),
  ]
  assert.equal(
    proseHtml(nodes),
    '<ol start="3"><li>First</li><li>Second<ul><li>Nested</li></ul></li></ol>',
  )
  assert.equal(prosePlainText(nodes), '3. First\n4. Second\n  - Nested')
})

test('serializes code blocks, tables and blockquotes without losing structure', () => {
  const nodes: ProseNode[] = [
    element('pre', [
      element('code', [text('const answer = 42\nconsole.log(answer)')], { language: 'ts' }),
    ]),
    element('table', [
      element('thead', [element('tr', [element('th', [text('Name')]), element('th', [text('Value')])])]),
      element('tbody', [element('tr', [element('td', [text('A < B')]), element('td', [text('1 & 2')])])]),
    ]),
    element('blockquote', [element('p', [text('Keep it simple')])]),
  ]
  assert.match(proseHtml(nodes), /<pre><code class="language-ts">const answer = 42\nconsole\.log\(answer\)<\/code><\/pre>/u)
  assert.match(proseHtml(nodes), /<table><thead><tr><th>Name<\/th><th>Value<\/th><\/tr><\/thead><tbody><tr><td>A &lt; B<\/td><td>1 &amp; 2<\/td><\/tr><\/tbody><\/table>/u)
  assert.match(proseHtml(nodes), /<blockquote><p>Keep it simple<\/p><\/blockquote>/u)
  assert.equal(
    prosePlainText(nodes),
    'const answer = 42\nconsole.log(answer)\n\nName\tValue\nA < B\t1 & 2\n\n> Keep it simple',
  )
})

test('keeps inline-only selections inline and drops empty blocks', () => {
  const nodes: ProseNode[] = [
    text('Selected '),
    element('em', [text('phrase')]),
    element('p', [text('   ')]),
  ]
  assert.equal(proseHtml(nodes), 'Selected <em>phrase</em>')
  assert.equal(prosePlainText(nodes), 'Selected phrase')
})

test('keeps local file references printable as code paths', () => {
  const nodes: ProseNode[] = [
    element('p', [text('See '), element('code', [text('src/app.ts')]), text(' for details.')]),
  ]
  assert.equal(proseHtml(nodes), '<p>See <code>src/app.ts</code> for details.</p>')
  assert.equal(prosePlainText(nodes), 'See src/app.ts for details.')
})
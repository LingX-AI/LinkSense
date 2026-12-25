import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_HIGHLIGHT_CHARS,
  highlightCodeCached,
  prismLanguageFor,
  tokenClassName,
  tokenizeCode,
} from '../src/renderer/src/codeHighlight.ts'

test('prismLanguageFor maps common aliases and falls back to null for unknown tags', () => {
  assert.equal(prismLanguageFor('ts'), 'typescript')
  assert.equal(prismLanguageFor('Language-TSX'), 'tsx')
  assert.equal(prismLanguageFor('sh'), 'bash')
  assert.equal(prismLanguageFor('zsh'), 'bash')
  assert.equal(prismLanguageFor('py'), 'python')
  assert.equal(prismLanguageFor('html'), 'markup')
  assert.equal(prismLanguageFor('patch'), 'diff')
  assert.equal(prismLanguageFor('yaml'), 'yaml')
  assert.equal(prismLanguageFor('unknown-lang'), null)
  assert.equal(prismLanguageFor(''), null)
  assert.equal(prismLanguageFor(null), null)
  assert.equal(prismLanguageFor(undefined), null)
})

test('tokenizeCode preserves exact source text across supported languages', () => {
  const samples: [string, string][] = [
    ['typescript', "export async function load(id: string): Promise<number> {\n  // fetch\n  return 42\n}\n"],
    ['tsx', 'export const App = () => <main className="box">{value}</main>\n'],
    ['python', 'def greet(name):\n    """doc"""\n    print(f"hi {name}")  # note\n'],
    ['bash', '# deploy\nexport TOKEN="abc $HOME"\nif [ -f package.json ]; then\n  pnpm build && echo "ok"\nfi\n'],
    ['json', '{"a": [1, true, null, "x"]}\n'],
    ['diff', '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old line\n+new line\n context\n'],
    ['css', '.card { color: #fff; margin: 4px 0; }\n'],
    ['markup', '<div class="wrap"><span>Hello</span></div>\n'],
    ['sql', "SELECT id, name FROM users WHERE active = true;\n"],
    ['yaml', 'name: demo\nports:\n  - 8080\n'],
  ]
  for (const [language, source] of samples) {
    const pieces = tokenizeCode(source, language)
    assert.ok(pieces !== null, `expected highlight for ${language}`)
    assert.equal(pieces.map(piece => piece.text).join(''), source, `text must round-trip for ${language}`)
    assert.ok(pieces.some(piece => piece.className !== ''), `expected colored tokens for ${language}`)
  }
})

test('bash grammar highlights variables, strings, and comments with semantic classes', () => {
  const source = '# note\n$HOME if then "text"'
  const pieces = tokenizeCode(source, 'bash')!
  const joined = (cls: string) => pieces.filter(p => p.className === cls).map(p => p.text).join(' ')
  assert.ok(joined('tok-comment').includes('# note'))
  assert.ok(joined('tok-variable').includes('$HOME'))
  assert.ok(joined('tok-keyword').includes('if'))
  assert.ok(joined('tok-string').includes('"text"'))
})

test('highlightCodeCached skips unknown languages and over-budget code safely', () => {
  assert.equal(highlightCodeCached('select 1', 'not-a-language'), null)
  const huge = 'a'.repeat(MAX_HIGHLIGHT_CHARS + 1)
  assert.equal(highlightCodeCached(huge, 'javascript'), null)
  const first = highlightCodeCached('const a = 1\n', 'ts')
  const second = highlightCodeCached('const a = 1\n', 'typescript')
  assert.equal(first, second, 'aliases share the same cache entry')
})

test('tokenClassName prioritizes strings and keywords over inner aliases', () => {
  assert.equal(tokenClassName(['punctuation']), '')
  assert.equal(tokenClassName(['string', 'attr-value']), 'tok-string')
  assert.equal(tokenClassName(['comment']), 'tok-comment')
  assert.equal(tokenClassName(['deleted']), 'tok-deletion')
  assert.equal(tokenClassName(['inserted']), 'tok-string')
  assert.equal(tokenClassName(['function', 'title']), 'tok-title')
})

test('bash string tokenizer runs in linear time on adversarial unclosed command substitutions', () => {
  const adversarial = '"' + '$()'.repeat(20_000)
  const start = performance.now()
  const pieces = tokenizeCode(adversarial, 'bash')
  const elapsed = performance.now() - start
  assert.ok(pieces !== null)
  assert.equal(pieces.map(piece => piece.text).join(''), adversarial)
  assert.ok(elapsed < 1_000, `Expected linear-time tokenization, took ${elapsed.toFixed(1)}ms`)
})

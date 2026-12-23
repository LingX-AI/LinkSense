import { Prism } from 'prism-react-renderer'

/**
 * Lightweight Prism-based code tokenization shared by chat code blocks and file previews.
 * Replaces the 170 KB `rehype-highlight` + `highlight.js` HAST pass with:
 * - viewport-gated rendering (`HighlightedCode` calls this only once near view),
 * - a small LRU cache so revisiting tasks never re-tokenizes unchanged code,
 * - a character budget so giant pasted logs never block the main thread.
 */

export interface HighlightPiece {
  text: string
  className: string
}

interface PrismTokenLike {
  type: string
  alias?: string | string[]
  content: string | PrismTokenLike[] | Array<string | PrismTokenLike>
}

/** Prism grammar keys shipped inside `prism-react-renderer`'s bundled Prism build. */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  js: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  py: 'python',
  python: 'python',
  json: 'json',
  jsonc: 'json',
  webmanifest: 'json',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  rs: 'rust',
  rust: 'rust',
  go: 'go',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  css: 'css',
  html: 'markup',
  htm: 'markup',
  xml: 'markup',
  markup: 'markup',
  svg: 'markup',
  vue: 'markup',
  sql: 'sql',
  graphql: 'graphql',
  sh: 'bash',
  bash: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  console: 'bash',
  diff: 'diff',
  patch: 'diff',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  kotlin: 'kotlin',
  objc: 'objectivec',
  objectivec: 'objectivec',
  regex: 'regex',
  coffee: 'coffeescript',
  coffeescript: 'coffeescript',
}

/** Only resolve languages backed by a loaded Prism grammar; unknown tags render plain text. */
export function prismLanguageFor(language: string | null | undefined): string | null {
  if (!language) return null
  ensurePrismGrammars()
  const normalized = language.trim().toLowerCase().replace(/^language-/, '')
  const key = LANGUAGE_ALIASES[normalized]
  if (!key) return null
  return (Prism.languages as Record<string, unknown>)[key] ? key : null
}

/** Semantic color classes mapped to LinkSense's existing code palette (token classes below). */
const TOKEN_CLASS_RULES: readonly (readonly [readonly string[], string])[] = [
  [['comment', 'prolog', 'doctype', 'cdata'], 'tok-comment'],
  [['inserted', 'addition'], 'tok-string'],
  [['deleted', 'deletion'], 'tok-deletion'],
  [['string', 'char', 'attr-value', 'template-string', 'triple-quoted-string'], 'tok-string'],
  [['keyword', 'important', 'control-flow', 'module'], 'tok-keyword'],
  [['number', 'boolean', 'constant', 'literal'], 'tok-number'],
  [['function', 'function-variable', 'method', 'title'], 'tok-title'],
  [['tag', 'selector'], 'tok-keyword'],
  [['attr-name', 'attribute', 'variable', 'property', 'parameter'], 'tok-variable'],
]

export function tokenClassName(types: readonly string[]): string {
  for (const [candidates, className] of TOKEN_CLASS_RULES) {
    if (types.some(type => candidates.includes(type))) return className
  }
  return ''
}

let grammarsReady = false

/** Register compact `bash` and `diff` grammars once on the bundled Prism instance. */
export function ensurePrismGrammars(): void {
  if (grammarsReady) return
  grammarsReady = true
  const languages = Prism.languages as Record<string, unknown>
  if (!languages.bash) {
    languages.bash = {
      comment: { pattern: /(^|[^\\])#.*/, lookbehind: true },
      string: [
        // Alternatives are pairwise disjoint on their leading characters
        // (\, $(, ${, lone $, non-\$") so matching cannot backtrack exponentially.
        { pattern: /"(?:\\[\s\S]|\$\([^)]*\)|\$\{[^}]*\}|\$(?![({])|[^\\"$])*"/, greedy: true },
        { pattern: /'[^']*'/, greedy: true },
      ],
      variable: /\$(?:\{[^}]+\}|[A-Za-z_]\w*|\d+|[?#@*!$])/,
      keyword: /\b(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|in|function|select)\b/,
      boolean: /\b(?:true|false)\b/,
      number: /\b\d+\b/,
      builtin: /\b(?:cd|echo|printf|cat|grep|rg|sed|awk|find|mkdir|rm|cp|mv|touch|chmod|curl|git|npm|pnpm|node|python3?|pip|cargo|go|docker|export|source|alias|pwd|which|read|local)\b/,
      operator: /&&|\|\||>>|<<|2>&1|[|=<>+!~^&;]/,
      punctuation: /[()[\]{}]/,
    }
  }
  if (!languages.diff) {
    languages.diff = {
      coord: /^@@.*$/gm,
      inserted: /^\+.*$/gm,
      deleted: /^-.*$/gm,
      comment: /^#.*/gm,
    }
  }
}

/** Exposed for token-level tests; verifies every piece concatenates back to the exact source. */
export function tokenizeCode(source: string, language: string | null | undefined): HighlightPiece[] | null {
  ensurePrismGrammars()
  const key = prismLanguageFor(language)
  if (!key) return null
  const grammar = (Prism.languages as Record<string, { tokenize?: unknown }>)[key]
  if (!grammar) return null
  const stream = Prism.tokenize(source, grammar as Parameters<typeof Prism.tokenize>[1])
  const pieces: HighlightPiece[] = []

  const push = (text: string, types: string[]) => {
    if (!text) return
    const className = tokenClassName(types)
    const last = pieces[pieces.length - 1]
    if (last && last.className === className) last.text += text
    else pieces.push({ text, className })
  }

  const walk = (nodes: unknown, types: string[]) => {
    if (typeof nodes === 'string') {
      push(nodes, types)
      return
    }
    if (Array.isArray(nodes)) {
      for (const node of nodes) walk(node, types)
      return
    }
    if (nodes && typeof nodes === 'object' && 'type' in nodes) {
      const token = nodes as PrismTokenLike
      const nextTypes = types.includes(token.type) ? types : [...types, token.type]
      walk(token.content, nextTypes)
    }
  }

  walk(stream, [])
  return pieces
}

export const MAX_HIGHLIGHT_CHARS = 60_000
const CACHE_LIMIT = 160
const cache = new Map<string, HighlightPiece[] | null>()

/** Cached highlighter; returns null when language is unsupported or source exceeds budget. */
export function highlightCodeCached(source: string, language: string | null | undefined): HighlightPiece[] | null {
  if (!source || source.length > MAX_HIGHLIGHT_CHARS) return null
  const grammarKey = prismLanguageFor(language)
  if (!grammarKey) return null
  const cacheKey = `${grammarKey}\u0000${source}`
  if (cache.has(cacheKey)) {
    const hit = cache.get(cacheKey)!
    cache.delete(cacheKey)
    cache.set(cacheKey, hit)
    return hit
  }
  const pieces = tokenizeCode(source, language)
  cache.set(cacheKey, pieces)
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return pieces
}

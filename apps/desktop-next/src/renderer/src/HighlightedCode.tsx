import { useMemo } from 'react'
import { highlightCodeCached } from './codeHighlight'
import { useOnceInView } from './useOnceInView'

type HighlightedPiece = { start: number; className: string; text: string }

/** Tokenize code lazily after its container first comes near the viewport. */
function useHighlightedPieces(
  source: string,
  language: string | null | undefined,
  seen: boolean,
): string | HighlightedPiece[] {
  return useMemo(() => {
    const pieces = seen ? highlightCodeCached(source, language) : null
    if (!pieces) return source
    let offset = 0
    return pieces.map((piece) => {
      const start = offset
      offset += piece.text.length
      return piece.className
        ? { start, className: piece.className, text: piece.text }
        : { start, className: '', text: piece.text }
    })
  }, [source, language, seen])
}

function renderPieces(nodes: string | HighlightedPiece[]) {
  if (typeof nodes === 'string') return nodes
  return nodes.map(node => node.className
    ? <span key={node.start} className={node.className}>{node.text}</span>
    : node.text)
}

/** Token fragment for official CodeBlockContent, which supplies its own <code>. */
export function HighlightedCodeNodes({
  source,
  language,
  seen,
}: {
  source: string
  language: string | null | undefined
  seen: boolean
}) {
  const nodes = useHighlightedPieces(source, language, seen)
  return <span className="inline whitespace-pre">{renderPieces(nodes)}</span>
}

/**
 * Renders a fenced code block's `<code>` contents. Syntax tokenization is deferred until the
 * block approaches the viewport, so switching threads never highlights off-screen code.
 */
export function HighlightedCode({
  source,
  language,
}: {
  source: string
  language: string | null | undefined
}) {
  const [ref, seen] = useOnceInView<HTMLElement>('300px')
  const nodes = useHighlightedPieces(source, language, seen)
  const className = language ? `language-${language}` : undefined
  return (
    <code ref={ref} className={className}>
      {renderPieces(nodes)}
    </code>
  )
}

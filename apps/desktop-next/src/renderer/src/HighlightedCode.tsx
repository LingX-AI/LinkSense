import { useMemo } from 'react'
import { highlightCodeCached } from './codeHighlight'
import { useOnceInView } from './useOnceInView'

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
  const nodes = useMemo(() => {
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
  const className = language ? `language-${language}` : undefined
  return (
    <code ref={ref} className={className}>
      {typeof nodes === 'string'
        ? nodes
        : nodes.map(node => node.className
          ? <span key={node.start} className={node.className}>{node.text}</span>
          : node.text)}
    </code>
  )
}

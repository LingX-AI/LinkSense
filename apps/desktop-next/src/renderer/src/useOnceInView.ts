import { useEffect, useRef, useState } from 'react'

/**
 * Reports whether the node has ever entered (or come near) the viewport.
 * Lazy panels use this to defer expensive mounting until the user scrolls near them.
 */
export function useOnceInView<T extends Element>(rootMargin = '400px') {
  const ref = useRef<T | null>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen) return
    const node = ref.current
    if (!node) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      setSeen(true)
      observer.disconnect()
    }, { rootMargin })
    observer.observe(node)
    return () => observer.disconnect()
  }, [rootMargin, seen])
  return [ref, seen] as const
}

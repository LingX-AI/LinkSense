import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface ActiveTooltip {
  target: HTMLElement
  text: string
}

interface TooltipPosition {
  left: number
  top: number
  side: 'top' | 'bottom'
}

const compact = (value: string) => {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > 88 ? `${text.slice(0, 85)}…` : text
}

function visibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (!(node instanceof HTMLElement) || node.classList.contains('sr-only') || node.hidden) return ''
  return Array.from(node.childNodes, visibleText).filter(Boolean).join(' ')
}

function tooltipText(target: HTMLElement): string | null {
  const explicit = target.dataset.tooltip
  if (explicit) return compact(explicit)

  const accessibleName = target.getAttribute('aria-label')
  if (accessibleName) return compact(accessibleName)

  const title = target.getAttribute('title')
  if (title && !/^[-a-z]+(?:_[-a-z]+)+$/i.test(title)) return compact(title)

  const menuLabel = target.querySelector<HTMLElement>('.popover-item-label')?.innerText
  if (menuLabel) return compact(menuLabel)

  return compact(visibleText(target))
}

/**
 * One consistent tooltip layer for buttons and explicit tooltip targets in the renderer.
 * Event delegation keeps controls lightweight and covers elements mounted later.
 */
export function ButtonTooltip() {
  const tooltipId = useId()
  const tooltipRef = useRef<HTMLDivElement>(null)
  const targetRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const nativeTitleRef = useRef<string | null>(null)
  const pointerDownAt = useRef(0)
  const [active, setActive] = useState<ActiveTooltip | null>(null)
  const [position, setPosition] = useState<TooltipPosition | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current === null) return
    window.clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  const restoreNativeTitle = useCallback(() => {
    const target = targetRef.current
    if (target && nativeTitleRef.current !== null && target.isConnected) {
      target.setAttribute('title', nativeTitleRef.current)
    }
    nativeTitleRef.current = null
  }, [])

  const dismiss = useCallback(() => {
    clearTimer()
    restoreNativeTitle()
    targetRef.current = null
    setActive(null)
    setPosition(null)
  }, [clearTimer, restoreNativeTitle])

  useEffect(() => {
    const schedule = (target: HTMLElement, delay: number) => {
      if (
        target.dataset.tooltipIgnore === 'true' ||
        target.closest('.popover, [role="menu"], [role="listbox"]')
      ) {
        dismiss()
        return
      }
      const text = tooltipText(target)
      if (!text) return

      if (targetRef.current !== target) {
        dismiss()
        targetRef.current = target
        nativeTitleRef.current = target.getAttribute('title')
        if (nativeTitleRef.current !== null) target.removeAttribute('title')
      }

      clearTimer()
      timerRef.current = window.setTimeout(() => {
        if (!target.isConnected) return dismiss()
        setPosition(null)
        setActive({ target, text })
      }, delay)
    }

    const targetFrom = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLElement>('button, [data-tooltip]') : null

    const onPointerOver = (event: PointerEvent) => {
      const target = targetFrom(event.target)
      if (!target || (event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return
      schedule(target, 420)
    }
    const onPointerOut = (event: PointerEvent) => {
      const target = targetFrom(event.target)
      if (!target || target !== targetRef.current) return
      if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return
      if (document.activeElement !== target) dismiss()
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = targetFrom(event.target)
      if (!target || performance.now() - pointerDownAt.current < 140) return
      schedule(target, 80)
    }
    const onFocusOut = (event: FocusEvent) => {
      const target = targetFrom(event.target)
      if (!target || target !== targetRef.current || target.matches(':hover')) return
      dismiss()
    }
    const onPointerDown = () => {
      pointerDownAt.current = performance.now()
      dismiss()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }

    document.addEventListener('pointerover', onPointerOver)
    document.addEventListener('pointerout', onPointerOut)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointerout', onPointerOut)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      dismiss()
    }
  }, [clearTimer, dismiss])

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current
    if (!active || !tooltip || !active.target.isConnected) return

    const anchor = active.target.getBoundingClientRect()
    const width = tooltip.offsetWidth
    const height = tooltip.offsetHeight
    const gap = 9
    const edge = 8
    const centered = anchor.left + anchor.width / 2 - width / 2
    const left = Math.min(Math.max(centered, edge), window.innerWidth - width - edge)
    const hasRoomAbove = anchor.top >= height + gap + edge
    const top = hasRoomAbove ? anchor.top - height - gap : anchor.bottom + gap
    setPosition({ left, top, side: hasRoomAbove ? 'top' : 'bottom' })
  }, [active])

  if (!active) return null

  return createPortal(
    <div
      ref={tooltipRef}
      id={tooltipId}
      role="tooltip"
      className={`button-tooltip${position ? ` is-ready is-${position.side}` : ''}`}
      style={position ? { left: position.left, top: position.top } : undefined}
    >
      {active.text}
    </div>,
    document.body,
  )
}

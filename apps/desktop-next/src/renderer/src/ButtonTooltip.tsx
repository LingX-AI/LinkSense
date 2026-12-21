import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buttonTooltipPosition, type TooltipPosition } from './browserOcclusion'
import { measureViewBounds } from './measureViewBounds'
import { compact, readableTextTooltip, tooltipTitle } from './tooltipText'

interface ActiveTooltip {
  target: HTMLElement
  text: string
}

function visibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (!(node instanceof HTMLElement) || node.classList.contains('sr-only') || node.hidden) return ''
  return Array.from(node.childNodes, visibleText).filter(Boolean).join(' ')
}

function isClipped(element: HTMLElement): boolean {
  const style = getComputedStyle(element)
  return (style.overflowX !== 'visible' && element.scrollWidth > element.clientWidth + 1)
    || (style.overflowY !== 'visible' && element.scrollHeight > element.clientHeight + 1)
}

function hasClippedContent(target: HTMLElement): boolean {
  return isClipped(target) || Array.from(target.querySelectorAll<HTMLElement>('*')).some(isClipped)
}

function tooltipText(target: HTMLElement): string | null {
  const explicit = target.dataset.tooltip
  if (explicit) return compact(explicit)

  const visible = compact(visibleText(target))
  if (visible && !hasClippedContent(target)) {
    return readableTextTooltip(visible, target.getAttribute('title'))
  }

  const accessibleName = target.getAttribute('aria-label')
  if (accessibleName) return compact(accessibleName)

  const title = tooltipTitle(target.getAttribute('title'))
  if (title) return title

  const menuLabel = target.querySelector<HTMLElement>('.popover-item-label')?.innerText
  if (menuLabel) return compact(menuLabel)

  return visible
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

    const browser = document.querySelector<HTMLElement>('.browser-viewport')
    setPosition(buttonTooltipPosition(
      active.target.getBoundingClientRect(), tooltip.offsetWidth, tooltip.offsetHeight,
      window.innerWidth, browser && measureViewBounds(browser),
    ))
  }, [active])

  if (!active) return null

  return createPortal(
    <div
      ref={tooltipRef}
      id={tooltipId}
      role="tooltip"
      data-browser-toolbar={active.target.closest('.browser-fallback') ? '' : undefined}
      className={`button-tooltip${position ? ` is-ready is-${position.side}` : ''}`}
      style={position ? { left: position.left, top: position.top } : undefined}
    >
      {active.text}
    </div>,
    document.body,
  )
}

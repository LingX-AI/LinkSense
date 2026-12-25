import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { WebContents } from 'electron'
import { browserUrl } from './browser-control.ts'
import { openInAppBrowserToolName, parseInAppBrowserToolArguments } from './in-app-browser-tools.ts'

export interface InAppBrowserAutomationTab {
  id: string
  index: number
  url: string | null
  title: string
  active: boolean
}

export interface InAppBrowserAutomationHost {
  tabs(): InAppBrowserAutomationTab[]
  ensureAttached(): void
  panelVisible(): boolean
  activeWebContents(): WebContents | null
  openInApp(url: string): Promise<void>
  navigate(url: string): Promise<void>
  newTab(url?: string | null): Promise<void>
  selectTab(index: number): Promise<void>
  closeTab(index?: number): Promise<void>
  goBack(): Promise<void>
  waitForIdle(timeoutMs?: number): Promise<void>
}

type ToolArgs = Record<string, unknown>
type PageSnapshot = { url: string; title: string; lines: string[] } | { error: string }
type TargetInfo = {
  ok: boolean
  error?: string
  x?: number
  y?: number
  width?: number
  height?: number
  tag?: string
  type?: string
  disabled?: boolean
  editable?: boolean
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const textResult = (text: string, isError = false): CallToolResult => isError
  ? { isError: true, content: [{ type: 'text', text }] }
  : { content: [{ type: 'text', text }] }

function fieldString(args: ToolArgs, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

function requireString(args: ToolArgs, key: string, message: string): string {
  const value = fieldString(args, key)
  if (!value) throw new Error(message)
  return value
}

function executePageFunction<T, A>(contents: WebContents, fn: (args: A) => T, args: A): Promise<T> {
  return contents.executeJavaScript(`(${fn.toString()})(${JSON.stringify(args)})`, true) as Promise<T>
}

async function currentPage(host: InAppBrowserAutomationHost): Promise<{ contents: WebContents; url: string; title: string }> {
  host.ensureAttached()
  await host.waitForIdle()
  const contents = host.activeWebContents()
  if (!contents) throw new Error('No page is open in the built-in browser. Open a URL first.')
  const url = contents.getURL()
  if (!url || url === 'about:blank') throw new Error('The built-in browser has no page open. Navigate to a URL first.')
  let title = contents.getTitle()
  if (!title) {
    try { title = String(await contents.executeJavaScript('document.title', true) ?? '') } catch { title = '' }
  }
  return { contents, url, title }
}

async function pageSummary(host: InAppBrowserAutomationHost, prefix: string): Promise<CallToolResult> {
  const page = await currentPage(host)
  return textResult(`${prefix}\n### Page\n- Page URL: ${page.url}\n- Page Title: ${page.title}`)
}

async function captureBrowserPage(contents: WebContents, rect?: { x: number; y: number; width: number; height: number }) {
  let lastError: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const image = rect ? await contents.capturePage(rect) : await contents.capturePage()
      if (!image.isEmpty()) return image
      lastError = new Error('Screenshot is empty')
    } catch (error) {
      lastError = error
    }
    // Hidden views stop producing compositor frames after navigation. Invalidating
    // the page makes the next capture trigger a paint without showing the panel.
    contents.invalidate()
    await delay(80)
  }
  throw lastError instanceof Error ? lastError : new Error('Screenshot is empty')
}

async function tabsSummary(host: InAppBrowserAutomationHost, prefix?: string): Promise<CallToolResult> {
  const tabs = host.tabs()
  const lines = tabs.length
    ? tabs.map(tab => `- ${tab.index}: ${tab.active ? '(current) ' : ''}${tab.title || 'Untitled'} - ${tab.url || 'about:blank'}`)
    : ['- (no open tabs)']
  return textResult([...(prefix ? [prefix] : []), '### Open tabs', ...lines].join('\n'))
}

async function settleAfterAction(
  host: InAppBrowserAutomationHost,
  previousContents: WebContents,
  timeoutMs = 600,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let active = false
  while (Date.now() < deadline) {
    const current = host.activeWebContents()
    if (current && !current.isDestroyed() && current.isLoading()) { active = true; break }
    if (!previousContents.isDestroyed() && previousContents.isLoading()) { active = true; break }
    if (current && current !== previousContents) { active = true; break }
    await delay(30)
  }
  if (active) await host.waitForIdle(20_000)
}

function electronKeyCode(key: string): string {
  const mapped: Record<string, string> = {
    Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Space: 'Space', Insert: 'Insert',
  }
  if (mapped[key]) return mapped[key]
  if (key === ' ') return 'Space'
  return key
}

async function scrollBackgroundPage(contents: WebContents, key: string): Promise<void> {
  const delta = key === 'PageDown' ? 0.85 : key === 'PageUp' ? -0.85 : 0
  const pixel = key === 'ArrowDown' ? 40 : key === 'ArrowUp' ? -40 : 0
  const script = key === 'Home' ? `(() => { const el = document.activeElement; if (el && (/^(?:INPUT|TEXTAREA|SELECT)$/u.test(el.tagName) || el.isContentEditable)) return false; window.scrollTo(0, 0); return true })()`
    : key === 'End' ? `(() => { const el = document.activeElement; if (el && (/^(?:INPUT|TEXTAREA|SELECT)$/u.test(el.tagName) || el.isContentEditable)) return false; window.scrollTo(0, document.documentElement.scrollHeight); return true })()`
    : delta ? `(() => { window.scrollBy(0, window.innerHeight * ${delta}); return true })()`
    : pixel ? `(() => { const el = document.activeElement; if (el && (/^(?:INPUT|TEXTAREA|SELECT)$/u.test(el.tagName) || el.isContentEditable)) return false; window.scrollBy(0, ${pixel}); return true })()`
    : ''
  if (!script) return
  await contents.executeJavaScript(script, true).catch(() => false)
}

function sendKey(contents: WebContents, key: string): void {
  const keyCode = electronKeyCode(key)
  contents.focus()
  if (key === 'Enter' || key === 'Return') {
    contents.sendInputEvent({ type: 'rawKeyDown', keyCode: 'Enter' })
    contents.sendInputEvent({ type: 'char', keyCode: '\r' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
    return
  }
  if (key === 'Space' || key === ' ') {
    contents.sendInputEvent({ type: 'rawKeyDown', keyCode: 'Space' })
    contents.sendInputEvent({ type: 'char', keyCode: ' ' })
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
    return
  }
  if (key.length === 1) {
    contents.sendInputEvent({ type: 'keyDown', keyCode })
    contents.sendInputEvent({ type: 'char', keyCode })
    contents.sendInputEvent({ type: 'keyUp', keyCode })
    return
  }
  contents.sendInputEvent({ type: 'rawKeyDown', keyCode })
  contents.sendInputEvent({ type: 'keyUp', keyCode })
}

function mouseButton(value: unknown): 'left' | 'right' | 'middle' {
  return value === 'right' || value === 'middle' ? value : 'left'
}

function mouseModifiers(value: unknown): Array<'shift' | 'control' | 'alt' | 'meta'> {
  if (!Array.isArray(value)) return []
  const result = new Set<'shift' | 'control' | 'alt' | 'meta'>()
  for (const item of value) {
    if (item === 'Alt') result.add('alt')
    else if (item === 'Control') result.add('control')
    else if (item === 'Meta') result.add('meta')
    else if (item === 'Shift') result.add('shift')
    else if (item === 'ControlOrMeta') result.add(process.platform === 'darwin' ? 'meta' : 'control')
  }
  return [...result]
}

function compileFinder(args: ToolArgs): (line: string) => boolean {
  const text = fieldString(args, 'text')
  const regex = fieldString(args, 'regex')
  if (text && regex) throw new Error('Provide either text or regex, not both')
  if (text) {
    const needle = text.toLowerCase()
    return line => line.toLowerCase().includes(needle)
  }
  if (regex) {
    const match = /^\/([\s\S]*)\/([a-z]*)$/.exec(regex)
    const expression = match ? new RegExp(match[1], match[2]) : new RegExp(regex)
    return line => {
      expression.lastIndex = 0
      return expression.test(line)
    }
  }
  throw new Error('Provide text or regex')
}

async function typeInto(
  contents: WebContents,
  target: string,
  text: string,
  slowly: boolean,
): Promise<void> {
  const focused = await executePageFunction(contents, focusTargetInPage, { target, select: true })
  if (!focused.ok) throw new Error(focused.error ?? 'Cannot focus element')
  contents.focus()
  if (!text) return
  if (slowly) {
    for (const character of text) {
      contents.insertText(character)
      await delay(12)
    }
  } else {
    contents.insertText(text)
  }
}

export async function callInAppBrowserTool(
  host: InAppBrowserAutomationHost,
  name: string,
  rawArgs: ToolArgs | undefined,
  signal: AbortSignal,
): Promise<CallToolResult> {
  try {
    signal.throwIfAborted()
    const args = parseInAppBrowserToolArguments(name, rawArgs)
    host.ensureAttached()
    switch (name) {
      case openInAppBrowserToolName: {
        const url = browserUrl(requireString(args, 'url', 'Missing browser URL'))
        await host.openInApp(url)
        return await pageSummary(host, `Opened ${url} in LinkSense's built-in browser.`)
      }
      case 'browser_navigate': {
        const url = browserUrl(requireString(args, 'url', 'Missing browser URL'))
        await host.navigate(url)
        return await pageSummary(host, `Navigated to ${url}.`)
      }
      case 'browser_navigate_back': {
        await host.goBack()
        return await pageSummary(host, 'Navigated back.')
      }
      case 'browser_snapshot': {
        if (signal.aborted) throw new Error('Browser action was aborted')
        const page = await currentPage(host)
        const result = await executePageFunction<PageSnapshot, { maxLines: number; target?: string; depth?: number }>(
          page.contents, snapshotInPage, {
            maxLines: 600,
            ...(fieldString(args, 'target') ? { target: fieldString(args, 'target') } : {}),
            ...(typeof args.depth === 'number' && Number.isFinite(args.depth) ? { depth: args.depth } : {}),
          },
        )
        if ('error' in result) throw new Error(result.error)
        return textResult(`### Page\n- Page URL: ${result.url}\n- Page Title: ${result.title}\n### Snapshot\n${result.lines.join('\n') || '(empty page)'}`)
      }
      case 'browser_find': {
        if (signal.aborted) throw new Error('Browser action was aborted')
        const page = await currentPage(host)
        const matches = compileFinder(args)
        const result = await executePageFunction<PageSnapshot, { maxLines: number }>(
          page.contents, snapshotInPage, { maxLines: 1200 },
        )
        if ('error' in result) throw new Error(result.error)
        const indices: number[] = []
        for (let index = 0; index < result.lines.length && indices.length < 30; index++) {
          if (matches(result.lines[index]!)) indices.push(index)
        }
        if (!indices.length) return textResult('### Result\nNo matches found.')
        const output = [`### Result Found ${indices.length} match${indices.length === 1 ? '' : 'es'} in the current page:`]
        for (const index of indices) {
          const from = Math.max(0, index - 2)
          const to = Math.min(result.lines.length, index + 3)
          output.push('---')
          for (let line = from; line < to; line++) output.push(`${line === index ? '> ' : '  '}${result.lines[line]}`)
        }
        if (indices.length >= 30) output.push('(more matches not shown)')
        return textResult(output.join('\n'))
      }
      case 'browser_click': {
        const target = requireString(args, 'target', 'Missing element target')
        const page = await currentPage(host)
        const info = await executePageFunction(page.contents, resolveTargetInPage, { target, scroll: true })
        if (!info.ok) throw new Error(info.error ?? 'Element not found')
        if (info.disabled) throw new Error('Element is disabled')
        if (info.x === undefined || info.y === undefined || !info.width || !info.height) throw new Error('Element is not visible')
        page.contents.focus()
        const x = Math.max(0, Math.round(info.x + info.width / 2))
        const y = Math.max(0, Math.round(info.y + info.height / 2))
        const button = mouseButton(args.button)
        const modifiers = mouseModifiers(args.modifiers)
        const clicks = args.doubleClick === true ? 2 : 1
        page.contents.sendInputEvent({ type: 'mouseMove', x, y })
        for (let click = 1; click <= clicks; click++) {
          page.contents.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: click, modifiers })
          page.contents.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: click, modifiers })
        }
        await settleAfterAction(host, page.contents)
        return await pageSummary(host, `Clicked ${target}.`)
      }
      case 'browser_type': {
        const target = requireString(args, 'target', 'Missing element target')
        const text = fieldString(args, 'text') ?? ''
        const page = await currentPage(host)
        await typeInto(page.contents, target, text, args.slowly === true)
        if (args.submit === true) {
          sendKey(page.contents, 'Enter')
          await settleAfterAction(host, page.contents)
        }
        return await pageSummary(host, `Typed ${JSON.stringify(text)} into ${target}.`)
      }
      case 'browser_press_key': {
        const key = requireString(args, 'key', 'Missing key')
        const page = await currentPage(host)
        sendKey(page.contents, key)
        if (!host.panelVisible()) await scrollBackgroundPage(page.contents, key)
        await settleAfterAction(host, page.contents)
        return await pageSummary(host, `Pressed ${key}.`)
      }
      case 'browser_fill_form': {
        if (!Array.isArray(args.fields) || !args.fields.length) throw new Error('Missing form fields')
        const page = await currentPage(host)
        for (const raw of args.fields) {
          if (!raw || typeof raw !== 'object') throw new Error('Invalid field')
          const field = raw as ToolArgs
          const target = requireString(field, 'target', 'Missing field target')
          const type = requireString(field, 'type', 'Missing field type')
          const value = fieldString(field, 'value') ?? ''
          if (type === 'textbox') {
            await typeInto(page.contents, target, value, false)
          } else if (type === 'checkbox' || type === 'radio' || type === 'combobox' || type === 'slider') {
            const result = await executePageFunction(page.contents, setControlInPage, { target, kind: type, value })
            if (!result.ok) throw new Error(result.error ?? `Cannot fill ${target}`)
          } else {
            throw new Error(`Unsupported form field type: ${type}`)
          }
        }
        return await pageSummary(host, `Filled ${args.fields.length} form field${args.fields.length === 1 ? '' : 's'}.`)
      }
      case 'browser_select_option': {
        const target = requireString(args, 'target', 'Missing element target')
        const values = Array.isArray(args.values) ? args.values.filter((value): value is string => typeof value === 'string') : []
        if (!values.length) throw new Error('Missing option values')
        const page = await currentPage(host)
        const result = await executePageFunction(page.contents, selectOptionInPage, { target, values })
        if (!result.ok) throw new Error(result.error ?? `Cannot select option in ${target}`)
        return await pageSummary(host, `Selected ${result.selected?.join(', ') || values.join(', ')}.`)
      }
      case 'browser_hover': {
        const target = requireString(args, 'target', 'Missing element target')
        const page = await currentPage(host)
        const info = await executePageFunction(page.contents, resolveTargetInPage, { target, scroll: true })
        if (!info.ok) throw new Error(info.error ?? 'Element not found')
        if (info.x === undefined || info.y === undefined || !info.width || !info.height) throw new Error('Element is not visible')
        const x = Math.max(0, Math.round(info.x + info.width / 2))
        const y = Math.max(0, Math.round(info.y + info.height / 2))
        page.contents.sendInputEvent({ type: 'mouseMove', x, y })
        await delay(80)
        return await pageSummary(host, `Hovered over ${target}.`)
      }
      case 'browser_tabs': {
        const action = requireString(args, 'action', 'Missing tabs action')
        if (action === 'list') return await tabsSummary(host)
        if (action === 'new') {
          const rawUrl = fieldString(args, 'url')
          const url = rawUrl ? browserUrl(rawUrl) : null
          await host.newTab(url)
          return url ? await pageSummary(host, `Opened new tab ${url}.`) : await tabsSummary(host, 'Opened a new tab.')
        }
        if (action === 'select') {
          if (typeof args.index !== 'number' || !Number.isInteger(args.index) || args.index < 0) throw new Error('Invalid tab index')
          await host.selectTab(args.index)
          return await tabsSummary(host, `Selected tab ${args.index}.`)
        }
        if (action === 'close') {
          const index = typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 ? args.index : undefined
          await host.closeTab(index)
          return await tabsSummary(host, index === undefined ? 'Closed the current tab.' : `Closed tab ${index}.`)
        }
        throw new Error(`Unsupported tabs action: ${action}`)
      }
      case 'browser_wait_for': {
        const seconds = typeof args.time === 'number' && Number.isFinite(args.time) ? Math.max(0, Math.min(args.time, 30)) : 0
        const text = fieldString(args, 'text')
        const textGone = fieldString(args, 'textGone')
        if (!seconds && !text && !textGone) throw new Error('Provide time, text, or textGone')
        const page = await currentPage(host)
        if (seconds) await delay(seconds * 1000)
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline) {
          let body = ''
          try { body = String(await page.contents.executeJavaScript('document.body ? document.body.innerText : ""', true) ?? '') } catch { body = '' }
          if (text && !body.includes(text)) { await delay(120); continue }
          if (textGone && body.includes(textGone)) { await delay(120); continue }
          return await pageSummary(host, 'Page condition satisfied.')
        }
        throw new Error('Timed out waiting for the page condition')
      }
      case 'browser_evaluate': {
        const fn = requireString(args, 'function', 'Missing evaluate function')
        const target = fieldString(args, 'target')
        const page = await currentPage(host)
        const prefix = target
          ? `const target = decodeURIComponent("${encodeURIComponent(target)}"); const match = /^@?(e\\d+)$/.exec(target); let element = match ? document.querySelector('[data-lsa-automation-ref="' + match[1] + '"]') : null; if (!element) { try { element = document.querySelector(target); } catch {} } if (!element) throw new Error('Element not found');`
          : ''
        const call = target ? `return await (${fn})(element);` : `return await (${fn})();`
        const value: unknown = await page.contents.executeJavaScript(`(async () => { ${prefix} ${call} })()`, true)
        let serialized: string
        if (value === undefined) serialized = 'undefined'
        else {
          try { serialized = JSON.stringify(value, null, 2) ?? String(value) } catch { serialized = String(value) }
        }
        return textResult(serialized)
      }
      case 'browser_take_screenshot': {
        const page = await currentPage(host)
        const target = fieldString(args, 'target')
        let image
        if (target) {
          const info = await executePageFunction(page.contents, resolveTargetInPage, { target, scroll: true })
          if (!info.ok) throw new Error(info.error ?? 'Element not found')
          const rect = {
            x: Math.max(0, Math.floor(info.x ?? 0)),
            y: Math.max(0, Math.floor(info.y ?? 0)),
            width: Math.max(1, Math.ceil(info.width ?? 1)),
            height: Math.max(1, Math.ceil(info.height ?? 1)),
          }
          image = await captureBrowserPage(page.contents, rect)
        } else {
          image = await captureBrowserPage(page.contents)
        }
        if (image.isEmpty()) throw new Error('Screenshot is empty')
        const format = args.type === 'jpeg' ? 'jpeg' : 'png'
        const buffer = format === 'jpeg' ? image.toJPEG(85) : image.toPNG()
        return {
          content: [
            { type: 'image', data: buffer.toString('base64'), mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png' },
            { type: 'text', text: 'Captured screenshot from the built-in browser.' },
          ],
        }
      }
      case 'browser_close': {
        await host.closeTab()
        return textResult('Closed the active built-in browser tab.')
      }
      default:
        throw new Error(`Unsupported built-in browser tool: ${name}`)
    }
  } catch (error) {
    return textResult(error instanceof Error ? error.message : String(error), true)
  }
}

function snapshotInPage(options: { maxLines?: number; target?: string; depth?: number }): PageSnapshot {
  const REF_ATTR = 'data-lsa-automation-ref'
  const NEXT_ATTR = 'data-lsa-automation-next'
  const maxLines = Math.max(1, Math.min(1500, Math.floor(options.maxLines ?? 600)))
  const maxDepth = options.depth === undefined ? Infinity : Math.max(0, Math.floor(options.depth))
  const root = document.body || document.documentElement
  let nextRef = Number(document.documentElement.getAttribute(NEXT_ATTR) || '1')
  if (!Number.isFinite(nextRef) || nextRef < 1) nextRef = 1
  const lines: string[] = []
  let visited = 0

  function clean(value: string | null | undefined, limit = 200): string {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text
  }
  function quote(value: string): string {
    return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
  }
  function visible(element: Element): boolean {
    if (element.closest('[hidden], [aria-hidden="true"]')) return false
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    const style = window.getComputedStyle(element)
    return style.display !== 'none' && style.visibility !== 'hidden'
  }
  function refFor(element: Element): string {
    let ref = element.getAttribute(REF_ATTR)
    if (!ref) {
      ref = 'e' + nextRef++
      element.setAttribute(REF_ATTR, ref)
    }
    return ref
  }
  function labelFor(element: Element): string {
    const aria = clean(element.getAttribute('aria-label'))
    if (aria) return aria
    const labelledBy = clean(element.getAttribute('aria-labelledby'))
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ')
      if (clean(text)) return clean(text)
    }
    if (element instanceof HTMLInputElement) {
      if (element.labels && element.labels.length) {
        const text = Array.from(element.labels).map(label => label.textContent || '').join(' ')
        if (clean(text)) return clean(text)
      }
      if (['button', 'submit', 'reset'].includes(element.type)) {
        return clean(element.value) || clean(element.title) || clean(element.name)
      }
      return clean(element.placeholder) || clean(element.title) || clean(element.name) || clean(element.id)
    }
    if (element instanceof HTMLTextAreaElement) {
      if (element.labels && element.labels.length) {
        const text = Array.from(element.labels).map(label => label.textContent || '').join(' ')
        if (clean(text)) return clean(text)
      }
      return clean(element.placeholder) || clean(element.title) || clean(element.name) || clean(element.id)
    }
    if (element instanceof HTMLSelectElement) {
      if (element.labels && element.labels.length) {
        const text = Array.from(element.labels).map(label => label.textContent || '').join(' ')
        if (clean(text)) return clean(text)
      }
      return clean(element.title) || clean(element.name) || clean(element.id)
    }
    if (element instanceof HTMLImageElement) return clean(element.alt) || clean(element.title)
    if (element instanceof HTMLAnchorElement || element instanceof HTMLButtonElement) {
      const text = clean((element as HTMLElement).innerText || element.textContent)
      if (text) return text
      const imageAlt = clean(element.querySelector('img')?.getAttribute('alt'))
      if (imageAlt) return imageAlt
      return clean(element.title)
    }
    return ''
  }
  function roleFor(element: Element): string {
    const explicit = clean(element.getAttribute('role')).split(/\s+/)[0]
    if (explicit) return explicit
    const tag = element.tagName.toLowerCase()
    if (tag === 'a') return (element as HTMLAnchorElement).href ? 'link' : ''
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'select') return 'combobox'
    if (tag === 'input') {
      const type = (element as HTMLInputElement).type.toLowerCase()
      if (type === 'hidden') return ''
      if (['button', 'submit', 'reset', 'image', 'file'].includes(type)) return 'button'
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'range') return 'slider'
      return 'textbox'
    }
    if (tag === 'img') return 'img'
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'p') return 'paragraph'
    if (tag === 'nav') return 'navigation'
    if (tag === 'main') return 'main'
    if (tag === 'header') return 'banner'
    if (tag === 'footer') return 'contentinfo'
    if (tag === 'form') return 'form'
    if (tag === 'table') return 'table'
    if (tag === 'ul' || tag === 'ol') return 'list'
    if (tag === 'li') return 'listitem'
    if (tag === 'article') return 'article'
    if (tag === 'dialog') return 'dialog'
    if (tag === 'iframe') return 'iframe'
    return ''
  }
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE', 'BASE', 'BR', 'HR', 'SVG'])
  const interactive = new Set(['link', 'button', 'textbox', 'checkbox', 'radio', 'combobox', 'slider'])
  const landmarks = new Set(['navigation', 'main', 'banner', 'contentinfo', 'form', 'region', 'article', 'dialog', 'table', 'list', 'listitem', 'iframe'])
  function push(line: string): boolean {
    if (lines.length >= maxLines) return false
    if (lines[lines.length - 1] === line) return true
    lines.push(line)
    return true
  }
  function visit(element: Element, depth: number): void {
    if (lines.length >= maxLines || visited >= 6000) return
    if (skipTags.has(element.tagName.toUpperCase())) return
    if (!visible(element)) return
    visited++
    const role = roleFor(element)
    const name = labelFor(element)
    let descend = true
    if (role) {
      if (role === 'heading') {
        const ref = refFor(element)
        const match = /^h([1-6])$/i.exec(element.tagName)
        const level = element.getAttribute('aria-level') || (match ? match[1] : '')
        push(`- heading${name ? ' ' + quote(name) : ''}${level ? ` [level=${level}]` : ''} [ref=${ref}]`)
        descend = false
      } else if (role === 'link') {
        const ref = refFor(element)
        push(`- link${name ? ' ' + quote(name) : ''} [ref=${ref}] [cursor=pointer]:`)
        const href = (element as HTMLAnchorElement).href
        if (href) push(`  - /url: ${clean(href, 500)}`)
        descend = false
      } else if (role === 'paragraph') {
        const ref = refFor(element)
        const text = clean((element as HTMLElement).innerText || element.textContent, 300)
        push(`- paragraph [ref=${ref}]${text ? ': ' + text : ''}`)
      } else if (role === 'img') {
        if (name) push(`- img ${quote(name)} [ref=${refFor(element)}]`)
        descend = false
      } else if (interactive.has(role)) {
        const ref = refFor(element)
        let extra = ''
        if (role === 'textbox' && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.value) {
          extra += ` value=${quote(clean(element.value, 120))}`
        }
        if ((role === 'checkbox' || role === 'radio') && element instanceof HTMLInputElement) {
          extra += ` [checked=${element.checked}]`
        }
        if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') extra += ' [disabled]'
        push(`- ${role}${name ? ' ' + quote(name) : ''} [ref=${ref}]${extra}${role === 'textbox' ? '' : ' [cursor=pointer]'}`)
        descend = false
      } else if (landmarks.has(role)) {
        if (name) push(`- ${role} ${quote(name)} [ref=${refFor(element)}]`)
      } else if (name) {
        push(`- ${role} ${quote(name)} [ref=${refFor(element)}]`)
      }
    }
    if (!descend || depth >= maxDepth) return
    let direct = ''
    for (const node of Array.from(element.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) direct += node.textContent || ''
    }
    direct = clean(direct, 300)
    if (direct && role !== 'paragraph' && !interactive.has(role)) {
      push(`- text${quote(direct)} [ref=${refFor(element)}]`)
    }
    for (const child of Array.from(element.children)) {
      if (lines.length >= maxLines) break
      visit(child, depth + 1)
    }
  }
  let start: Element = root
  if (options.target) {
    const target = options.target.trim()
    const refMatch = /^@?(e\d+)$/.exec(target)
    let element: Element | null = null
    if (refMatch) element = document.querySelector(`[${REF_ATTR}="${refMatch[1]}"]`)
    if (!element) {
      try { element = document.querySelector(target) } catch { element = null }
    }
    if (!element) return { error: 'Element not found: ' + target }
    start = element
  }
  visit(start, 0)
  document.documentElement.setAttribute(NEXT_ATTR, String(nextRef))
  if (lines.length >= maxLines) lines.push('- [snapshot truncated]')
  return { url: location.href, title: document.title, lines }
}

function resolveTargetInPage(args: { target: string; scroll?: boolean }): TargetInfo {
  const REF_ATTR = 'data-lsa-automation-ref'
  const target = String(args.target ?? '').trim()
  if (!target) return { ok: false, error: 'Missing element target' }
  const refMatch = /^@?(e\d+)$/.exec(target)
  let element: Element | null = null
  if (refMatch) element = document.querySelector(`[${REF_ATTR}="${refMatch[1]}"]`)
  if (!element) {
    try { element = document.querySelector(target) } catch { element = null }
  }
  if (!element) return { ok: false, error: 'Element not found: ' + target }
  if (args.scroll !== false) element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return { ok: false, error: 'Element is not visible' }
  const tag = element.tagName.toLowerCase()
  const type = element instanceof HTMLInputElement ? element.type.toLowerCase() : ''
  const disabled = (element instanceof HTMLButtonElement || element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)
    ? element.disabled
    : element.getAttribute('aria-disabled') === 'true'
  const editable = (element instanceof HTMLInputElement &&
      !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'hidden', 'range', 'image'].includes(type)) ||
    element instanceof HTMLTextAreaElement || (element as HTMLElement).isContentEditable === true
  return { ok: true, x: rect.left, y: rect.top, width: rect.width, height: rect.height, tag, type, disabled, editable }
}

function focusTargetInPage(args: { target: string; select?: boolean }): { ok: boolean; error?: string } {
  const REF_ATTR = 'data-lsa-automation-ref'
  const target = String(args.target ?? '').trim()
  const refMatch = /^@?(e\d+)$/.exec(target)
  let element: Element | null = null
  if (refMatch) element = document.querySelector(`[${REF_ATTR}="${refMatch[1]}"]`)
  if (!element) {
    try { element = document.querySelector(target) } catch { element = null }
  }
  if (!element) return { ok: false, error: 'Element not found: ' + target }
  const type = element instanceof HTMLInputElement ? element.type.toLowerCase() : ''
  const editable = (element instanceof HTMLInputElement &&
      !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'hidden', 'range', 'image'].includes(type)) ||
    element instanceof HTMLTextAreaElement || (element as HTMLElement).isContentEditable === true
  if (!editable) return { ok: false, error: 'Element is not editable' }
  if ((element as HTMLInputElement).disabled) return { ok: false, error: 'Element is disabled' }
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  ;(element as HTMLElement).focus({ preventScroll: true })
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (args.select !== false) element.select()
    else element.setSelectionRange(element.value.length, element.value.length)
  } else if ((element as HTMLElement).isContentEditable) {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
  return { ok: true }
}

function setControlInPage(args: { target: string; kind: string; value: string }): { ok: boolean; error?: string } {
  const REF_ATTR = 'data-lsa-automation-ref'
  const target = String(args.target ?? '').trim()
  const refMatch = /^@?(e\d+)$/.exec(target)
  let element: Element | null = null
  if (refMatch) element = document.querySelector(`[${REF_ATTR}="${refMatch[1]}"]`)
  if (!element) {
    try { element = document.querySelector(target) } catch { element = null }
  }
  if (!element) return { ok: false, error: 'Element not found: ' + target }
  if (args.kind === 'checkbox' || args.kind === 'radio') {
    if (!(element instanceof HTMLInputElement)) return { ok: false, error: 'Element is not a checkbox or radio' }
    const checked = ['true', 'checked', '1', 'on', 'yes'].includes(args.value.toLowerCase())
    if (element.checked !== checked) element.click()
    return { ok: true }
  }
  if (args.kind === 'combobox') {
    if (!(element instanceof HTMLSelectElement)) return { ok: false, error: 'Element is not a native select control' }
    const option = Array.from(element.options).find(candidate =>
      candidate.value === args.value || candidate.label === args.value || (candidate.textContent || '').trim() === args.value)
    if (!option) return { ok: false, error: 'Option not found: ' + args.value }
    element.value = option.value
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true }
  }
  if (args.kind === 'slider') {
    if (!(element instanceof HTMLInputElement)) return { ok: false, error: 'Element is not a slider' }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(element, args.value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true }
  }
  return { ok: false, error: 'Unsupported form control' }
}

function selectOptionInPage(args: { target: string; values: string[] }): { ok: boolean; error?: string; selected?: string[] } {
  const REF_ATTR = 'data-lsa-automation-ref'
  const target = String(args.target ?? '').trim()
  const refMatch = /^@?(e\d+)$/.exec(target)
  let element: Element | null = null
  if (refMatch) element = document.querySelector(`[${REF_ATTR}="${refMatch[1]}"]`)
  if (!element) {
    try { element = document.querySelector(target) } catch { element = null }
  }
  if (!element) return { ok: false, error: 'Element not found: ' + target }
  if (!(element instanceof HTMLSelectElement)) return { ok: false, error: 'Element is not a select control' }
  const options = Array.from(element.options)
  const matched = options.filter(option => args.values.includes(option.value) ||
    args.values.includes(option.label) || args.values.includes((option.textContent || '').trim()))
  if (!matched.length) return { ok: false, error: 'No matching option found' }
  if (element.multiple) {
    for (const option of options) option.selected = matched.includes(option)
  } else {
    element.value = matched[0]!.value
  }
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, selected: matched.map(option => option.label || option.value) }
}

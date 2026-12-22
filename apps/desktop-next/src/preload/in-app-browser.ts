import { ipcRenderer, webFrame } from 'electron'
import {
  browserAnnotationNoteLimit, desktopBrowserAnnotationLimit,
  type BrowserAnnotation, type BrowserAnnotationColor, type BrowserAnnotationLineWidth,
  type BrowserAnnotationShape, type BrowserAnnotationTool, type DesktopBrowserAnnotationCommand,
  type DesktopBrowserAnnotationPageEvent, type DesktopBrowserAnnotationState,
} from '../shared/in-app-browser'

type Labels = Record<string, string>
type Point = { x: number; y: number }
type Rect = { x: number; y: number; width: number; height: number }
type Drawing = { shape: BrowserAnnotationShape; start: Point; end: Point; points: Point[] }

const rootId = 'linksense-browser-annotation-root'
const colors: Record<BrowserAnnotationColor, string> = {
  clay: '#d97757', red: '#ef4444', blue: '#3b82f6', green: '#22c55e', black: '#111827', white: '#ffffff',
}
const widths: Record<BrowserAnnotationLineWidth, number> = { thin: 2, medium: 3, thick: 5, 'extra-thick': 8 }
const icons: Record<string, string> = {
  select: '<path d="m5 3 13 8-5.5 1.6L10 18z" transform="translate(0 1.5)"/>',
  pen: '<path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10z"/><path d="m13.5 7.5 3 3"/>',
  shapes: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  text: '<path d="M5 5h14M12 5v14M9 19h6"/>',
  color: '<circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/>',
  width: '<path d="M5 7h14M5 12h14M5 17h14"/>',
  clear: '<path d="M5 7h14M9 7V5h6v2M8 7l1 12h6l1-12"/>',
  send: '<path d="M5 12h13M13 6l6 6-6 6"/>',
  add: '<path d="m5 12 4 4 10-9"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  hide: '<path d="m6 6 12 12M18 6 6 18"/>',
}

let labels: Labels = {}
let theme: 'light' | 'dark' = 'light'
let mounted = false
let host: HTMLDivElement | null = null
let hitLayer: HTMLDivElement | null = null
let hoverBox: HTMLDivElement | null = null
let selectionBox: HTMLDivElement | null = null
let svg: SVGSVGElement | null = null
let pins: HTMLDivElement | null = null
let note: HTMLDivElement | null = null
let noteInput: HTMLInputElement | null = null
let toolbar: HTMLDivElement | null = null
let popover: HTMLDivElement | null = null
let toast: HTMLDivElement | null = null
let textInput: HTMLInputElement | null = null
const active: DesktopBrowserAnnotationState = {
  active: false, toolsVisible: true, tool: 'select', count: 0, selectedId: null,
}
let annotations: BrowserAnnotation[] = []
let drawing: Drawing | null = null
let hoverRect: Rect | null = null
let color: BrowserAnnotationColor = 'clay'
let lineWidth: BrowserAnnotationLineWidth = 'medium'
let captureMode = false
let nextNumber = 1
let noteTimer: number | null = null
let hoverFrame: number | null = null
let queuedCommands: DesktopBrowserAnnotationCommand[] = []

function send(event: DesktopBrowserAnnotationPageEvent) {
  ipcRenderer.send('in-app-browser:annotation-event', event)
}

function sendState() {
  send({
    type: 'state',
    state: {
      active: active.active,
      toolsVisible: active.toolsVisible,
      tool: active.tool,
      count: annotations.length,
      selectedId: active.selectedId,
    },
  })
}

function label(key: string, fallback = '') {
  return labels[key] || fallback
}

function isolate(element: HTMLElement) {
  for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'keypress', 'input', 'wheel']) {
    element.addEventListener(type, event => event.stopPropagation())
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function rectFromPoints(points: readonly Point[]): Rect {
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  const right = Math.max(...xs)
  const bottom = Math.max(...ys)
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

function annotationBounds(annotation: BrowserAnnotation): Rect {
  if (annotation.kind === 'drawing') {
    if (annotation.points?.length) return rectFromPoints(annotation.points)
    if (annotation.start && annotation.end) return rectFromPoints([annotation.start, annotation.end])
  }
  return annotation.rect
}

function escapeAttribute(value: string) {
  return value.replace(/[&<>"']/gu, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character] ?? character))
}

function cssPath(element: Element) {
  const parts: string[] = []
  let current: Element | null = element
  for (let depth = 0; current && depth < 5 && current !== document.documentElement; depth++) {
    const tag = current.tagName.toLowerCase()
    if (current.id) {
      parts.unshift(`${tag}#${CSS.escape(current.id)}`)
      break
    }
    const classes = [...current.classList].slice(0, 2).map(name => '.' + CSS.escape(name)).join('')
    const siblings = current.parentElement
      ? [...current.parentElement.children].filter(child => child.tagName === current?.tagName)
      : [current]
    const index = siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(current) + 1})` : ''
    parts.unshift(tag + classes + index)
    current = current.parentElement
  }
  return parts.join(' > ').slice(0, 320)
}

function elementHtml(element: Element) {
  const tag = element.tagName.toLowerCase()
  const id = element.id ? ` id="${escapeAttribute(element.id.slice(0, 48))}"` : ''
  const classes = [...element.classList].slice(0, 4).map(name => name.slice(0, 36)).join(' ')
  const classAttribute = classes ? ` class="${escapeAttribute(classes)}"` : ''
  const role = element.getAttribute('role')
  const roleAttribute = role ? ` role="${escapeAttribute(role.slice(0, 32))}"` : ''
  return `<${tag}${id}${classAttribute}${roleAttribute}>`.slice(0, 320)
}

function elementLabel(element: Element) {
  const named = element.getAttribute('aria-label')?.trim() ||
    (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? element.placeholder?.trim()
      : '')
  const text = named || (element.textContent ?? '').replace(/\s+/gu, ' ').trim()
  return (text || element.tagName.toLowerCase()).slice(0, 180)
}

function findElement(x: number, y: number) {
  for (const element of document.elementsFromPoint(x, y)) {
    if (host?.contains(element) || element === document.documentElement) continue
    return element
  }
  return null
}

const contextStyleProperties = [
  'display', 'position', 'color', 'background-color', 'font-size', 'font-weight', 'line-height',
  'font-family', 'padding', 'margin', 'border', 'border-radius', 'gap', 'flex-direction',
  'grid-template-columns', 'width', 'height', 'max-width',
] as const

function elementContext(element: Element) {
  const computed = window.getComputedStyle(element)
  const styles: Record<string, string> = {}
  for (const property of contextStyleProperties) {
    const value = computed.getPropertyValue(property).trim().replace(/\s+/gu, ' ')
    if (value) styles[property] = value.slice(0, 160)
  }
  const ancestors: string[] = []
  let parent = element.parentElement
  while (parent && parent !== document.documentElement && ancestors.length < 4) {
    ancestors.push(elementHtml(parent))
    parent = parent.parentElement
  }
  const siblings = element.parentElement
    ? [...element.parentElement.children].filter(child => child !== element).slice(0, 6).map(elementHtml)
    : []
  return {
    styles,
    ...(ancestors.length ? { ancestors } : {}),
    ...(siblings.length ? { siblings } : {}),
  }
}

function elementSelectionRect(element: Element): Rect {
  const bounds = element.getBoundingClientRect()
  if (bounds.width > 480 && bounds.height < 160 && !element.querySelector('*')) {
    const range = document.createRange()
    range.selectNodeContents(element)
    const text = range.getBoundingClientRect()
    if (text.width > 0 && text.height > 0) {
      return { x: text.x, y: text.y, width: text.width, height: text.height }
    }
  }
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
}

function renderHover() {
  if (!hoverBox) return
  if (!active.active || active.tool !== 'select' || !hoverRect || drawing || captureMode) {
    hoverBox.hidden = true
    return
  }
  hoverBox.hidden = false
  hoverBox.style.left = `${hoverRect.x}px`
  hoverBox.style.top = `${hoverRect.y}px`
  hoverBox.style.width = `${hoverRect.width}px`
  hoverBox.style.height = `${hoverRect.height}px`
}

function renderSelection() {
  if (!selectionBox) return
  const selected = annotations.find(annotation => annotation.id === active.selectedId)
  if (!selected || captureMode) {
    selectionBox.hidden = true
    return
  }
  const bounds = annotationBounds(selected)
  selectionBox.hidden = false
  selectionBox.style.left = `${bounds.x}px`
  selectionBox.style.top = `${bounds.y}px`
  selectionBox.style.width = `${bounds.width}px`
  selectionBox.style.height = `${bounds.height}px`
}

function svgElement<K extends keyof SVGElementTagNameMap>(name: K) {
  return document.createElementNS('http://www.w3.org/2000/svg', name)
}

function drawShape(group: SVGElement, shape: BrowserAnnotationShape, data: Drawing, colorValue: string, strokeWidth: number) {
  const stroke = colorValue
  const common = {
    fill: 'none', stroke, 'stroke-width': String(strokeWidth), 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  }
  const set = (element: SVGElement, attributes: Record<string, string>) => {
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    group.appendChild(element)
  }
  if (shape === 'pen') {
    if (data.points.length < 2) return
    set(svgElement('path'), { ...common, d: data.points.map((point, index) =>
      `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ') })
    return
  }
  if (shape === 'line' || shape === 'arrow') {
    set(svgElement('line'), { ...common, x1: String(data.start.x), y1: String(data.start.y),
      x2: String(data.end.x), y2: String(data.end.y) })
    if (shape === 'arrow') {
      const angle = Math.atan2(data.end.y - data.start.y, data.end.x - data.start.x)
      const size = Math.max(8, strokeWidth * 3)
      const left = { x: data.end.x - size * Math.cos(angle - Math.PI / 6), y: data.end.y - size * Math.sin(angle - Math.PI / 6) }
      const right = { x: data.end.x - size * Math.cos(angle + Math.PI / 6), y: data.end.y - size * Math.sin(angle + Math.PI / 6) }
      set(svgElement('polygon'), { fill: stroke, stroke: 'none',
        points: `${data.end.x},${data.end.y} ${left.x},${left.y} ${right.x},${right.y}` })
    }
    return
  }
  const bounds = rectFromPoints([data.start, data.end])
  if (shape === 'rectangle') {
    set(svgElement('rect'), { ...common, x: String(bounds.x), y: String(bounds.y),
      width: String(bounds.width), height: String(bounds.height) })
  } else {
    set(svgElement('ellipse'), { ...common, cx: String(bounds.x + bounds.width / 2),
      cy: String(bounds.y + bounds.height / 2), rx: String(bounds.width / 2), ry: String(bounds.height / 2) })
  }
}

function renderAnnotations() {
  if (!svg) return
  const viewportWidth = Math.max(1, window.innerWidth)
  const viewportHeight = Math.max(1, window.innerHeight)
  svg.setAttribute('viewBox', `0 0 ${viewportWidth} ${viewportHeight}`)
  svg.replaceChildren()
  for (const annotation of annotations) {
    if (annotation.kind === 'element') {
      const outline = svgElement('rect')
      outline.setAttribute('class', 'lsa-annotation lsa-chrome')
      outline.setAttribute('x', String(annotation.rect.x))
      outline.setAttribute('y', String(annotation.rect.y))
      outline.setAttribute('width', String(annotation.rect.width))
      outline.setAttribute('height', String(annotation.rect.height))
      outline.setAttribute('fill', 'none')
      outline.setAttribute('stroke', 'var(--lsa-accent)')
      outline.setAttribute('stroke-width', '2')
      svg.appendChild(outline)
    } else if (annotation.kind === 'drawing' && annotation.shape) {
      const group = svgElement('g')
      group.setAttribute('class', 'lsa-annotation')
      const points = annotation.points ?? []
      drawShape(group, annotation.shape, {
        shape: annotation.shape, start: annotation.start ?? { x: 0, y: 0 }, end: annotation.end ?? { x: 0, y: 0 }, points,
      }, colors[annotation.color ?? 'clay'], widths[annotation.lineWidth ?? 'medium'])
      svg.appendChild(group)
    } else if (annotation.kind === 'text' && annotation.text) {
      const text = svgElement('text')
      text.setAttribute('class', 'lsa-annotation lsa-text-annotation')
      text.setAttribute('x', String(annotation.rect.x + 4))
      text.setAttribute('y', String(annotation.rect.y + 18))
      text.setAttribute('fill', colors[annotation.color ?? 'clay'])
      text.setAttribute('stroke', theme === 'dark' ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.9)')
      text.setAttribute('stroke-width', '3')
      text.setAttribute('paint-order', 'stroke')
      text.setAttribute('font-size', '16')
      text.setAttribute('font-family', 'system-ui, sans-serif')
      text.setAttribute('font-weight', '600')
      text.textContent = annotation.text.slice(0, 200)
      svg.appendChild(text)
    }
  }
  if (drawing) {
    const group = svgElement('g')
    group.setAttribute('class', 'lsa-annotation lsa-in-progress')
    drawShape(group, drawing.shape, drawing, colors[color], widths[lineWidth])
    svg.appendChild(group)
  }
}

function renderPins() {
  if (!pins) return
  pins.replaceChildren()
  if (captureMode) return
  for (const annotation of annotations) {
    const bounds = annotationBounds(annotation)
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'lsa-pin'
    pin.textContent = String(annotation.number)
    const pinLabel = label('selectedElement')
      ? `${label('selectedElement')}: ${annotation.label}` : annotation.label
    pin.title = pinLabel
    pin.setAttribute('aria-label', pinLabel)
    pin.style.setProperty('--lsa-x', `${clamp(bounds.x - 9, 4, Math.max(4, window.innerWidth - 28))}px`)
    pin.style.setProperty('--lsa-y', `${clamp(bounds.y - 10, 4, Math.max(4, window.innerHeight - 28))}px`)
    pin.addEventListener('pointerdown', event => {
      event.preventDefault()
      event.stopPropagation()
      active.selectedId = annotation.id
      openNote(annotation)
      render()
      sendState()
    })
    pins.appendChild(pin)
  }
}

function positionNote(annotation: BrowserAnnotation) {
  if (!note) return
  const bounds = annotationBounds(annotation)
  const width = Math.min(320, Math.max(220, window.innerWidth - 16))
  const left = clamp(bounds.x + bounds.width / 2 - width / 2, 8, Math.max(8, window.innerWidth - width - 8))
  const below = bounds.y + bounds.height + 10
  const top = below + 44 < window.innerHeight ? below : clamp(bounds.y - 48, 8, Math.max(8, window.innerHeight - 48))
  note.style.left = `${left}px`
  note.style.top = `${top}px`
  note.style.width = `${width}px`
}

function openNote(annotation: BrowserAnnotation) {
  if (!note || !noteInput) return
  active.selectedId = annotation.id
  note.hidden = false
  noteInput.value = annotation.note
  noteInput.placeholder = label('notePlaceholder')
  positionNote(annotation)
  renderSelection()
  focusNoteInput()
  window.requestAnimationFrame(focusNoteInput)
}

function focusNoteInput() {
  if (captureMode || !note || note.hidden || !noteInput) return
  if (document.activeElement !== noteInput) noteInput.focus({ preventScroll: true })
}

function closeNote() {
  if (noteTimer !== null) {
    window.clearTimeout(noteTimer)
    noteTimer = null
  }
  if (note) note.hidden = true
}

function flushNote() {
  if (!noteInput || !active.selectedId) return
  const annotation = annotations.find(item => item.id === active.selectedId)
  if (!annotation || annotation.note === noteInput.value) return
  annotation.note = noteInput.value.slice(0, browserAnnotationNoteLimit)
  send({ type: 'updated', annotation })
}

function renderToolbar() {
  if (!toolbar) return
  const show = active.toolsVisible
  toolbar.hidden = !show
  const selectMode = active.active && active.tool === 'select'
  const drawMode = active.active && active.tool !== 'select'
  for (const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    const tool = button.dataset.tool as BrowserAnnotationTool | 'shapes'
    const shapeActive = tool === 'shapes' && ['line', 'arrow', 'rectangle', 'ellipse'].includes(active.tool)
    button.setAttribute('aria-pressed', String(active.active && (tool === active.tool || shapeActive)))
  }
  for (const element of toolbar.querySelectorAll<HTMLElement>('[data-show]')) {
    const modes = element.dataset.show!.split(' ')
    const visible = modes.includes('always') ||
      (modes.includes('select') && selectMode) ||
      (modes.includes('draw') && drawMode) ||
      (modes.includes('idle') && !active.active)
    element.hidden = !visible
  }
  const clear = toolbar.querySelector<HTMLButtonElement>('[data-action="clear"]')
  const sendButton = toolbar.querySelector<HTMLButtonElement>('[data-action="send"]')
  const addButton = toolbar.querySelector<HTMLButtonElement>('[data-action="add"]')
  if (clear) clear.disabled = annotations.length === 0
  if (sendButton) sendButton.disabled = annotations.length === 0
  if (addButton) addButton.disabled = annotations.length === 0
  const count = toolbar.querySelector<HTMLElement>('.lsa-count')
  if (count) count.textContent = `${annotations.length} ${label('selectedElements')}`.trim()
}

function render() {
  if (!host) return
  host.dataset.mode = active.active ? 'on' : 'off'
  host.dataset.theme = theme
  host.dataset.capture = captureMode ? 'true' : 'false'
  if (hitLayer) hitLayer.style.setProperty(
    'pointer-events', active.active && !captureMode ? 'auto' : 'none', 'important',
  )
  renderAnnotations()
  renderPins()
  renderSelection()
  renderHover()
  renderToolbar()
}

function setMode(activeValue: boolean) {
  active.active = activeValue
  if (activeValue && !active.toolsVisible) active.toolsVisible = true
  if (!activeValue) {
    drawing = null
    closeNote()
    closePopover()
    cancelTextInput()
    active.tool = 'select'
  }
  render()
  sendState()
}

function setTool(tool: BrowserAnnotationTool) {
  active.tool = tool
  active.active = true
  active.toolsVisible = true
  drawing = null
  closePopover()
  cancelTextInput()
  if (tool !== 'select') closeNote()
  render()
  sendState()
}

function closePopover() {
  if (popover) popover.hidden = true
}

function cancelTextInput() {
  if (!textInput) return
  textInput.remove()
  textInput = null
}

function clearAll() {
  annotations = []
  active.selectedId = null
  nextNumber = 1
  drawing = null
  closeNote()
  cancelTextInput()
  send({ type: 'cleared' })
  render()
  sendState()
}

function removeAnnotation(id: string) {
  annotations = annotations.filter(annotation => annotation.id !== id)
  if (active.selectedId === id) {
    active.selectedId = null
    closeNote()
  }
  render()
  sendState()
}

function addAnnotation(input: Omit<BrowserAnnotation, 'id' | 'number' | 'note' | 'url' | 'pageTitle' | 'viewport'>) {
  if (annotations.length >= desktopBrowserAnnotationLimit) {
    showToast(label('limit'))
    send({ type: 'notice', kind: 'limit' })
    return null
  }
  const annotation: BrowserAnnotation = {
    ...input,
    id: crypto.randomUUID(),
    number: nextNumber++,
    note: '',
    url: location.href,
    pageTitle: (document.title || '').slice(0, 256),
    viewport: { width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) },
  }
  annotations.push(annotation)
  active.selectedId = annotation.id
  send({ type: 'created', annotation })
  render()
  sendState()
  return annotation
}

function selectElementAt(x: number, y: number) {
  const element = findElement(x, y)
  if (!element) return
  const rect = elementSelectionRect(element)
  if (rect.width < 1 || rect.height < 1) return
  const annotation = addAnnotation({
    kind: 'element',
    label: elementLabel(element),
    selector: cssPath(element),
    element: elementHtml(element),
    context: elementContext(element),
    rect,
  })
  if (annotation) {
    openNote(annotation)
    render()
  }
}

function startDrawing(point: Point) {
  if (!active.active || active.tool === 'select' || active.tool === 'text') return
  const shape: BrowserAnnotationShape = active.tool === 'pen' ? 'pen' : active.tool
  drawing = { shape, start: point, end: point, points: shape === 'pen' ? [point] : [] }
  render()
}

function moveDrawing(point: Point) {
  if (!drawing) return
  drawing.end = point
  if (drawing.shape === 'pen') drawing.points.push(point)
  render()
}

function finishDrawing() {
  if (!drawing) return
  const current = drawing
  drawing = null
  if (current.shape === 'pen' && current.points.length < 2) { render(); return }
  const bounds = current.shape === 'pen'
    ? rectFromPoints(current.points)
    : rectFromPoints([current.start, current.end])
  if (bounds.width < 2 && bounds.height < 2) { render(); return }
  addAnnotation({
    kind: 'drawing',
    shape: current.shape,
    points: current.shape === 'pen' ? current.points : undefined,
    start: current.shape === 'pen' ? undefined : current.start,
    end: current.shape === 'pen' ? undefined : current.end,
    rect: bounds,
    label: label('drawing', current.shape),
    color,
    lineWidth,
  })
}

function openTextInput(point: Point) {
  cancelTextInput()
  if (!host) return
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'lsa-text-input'
  input.maxLength = 240
  input.placeholder = label('text')
  input.style.setProperty('--lsa-x', `${clamp(point.x, 8, Math.max(8, window.innerWidth - 220))}px`)
  input.style.setProperty('--lsa-y', `${clamp(point.y, 8, Math.max(8, window.innerHeight - 44))}px`)
  input.addEventListener('pointerdown', event => event.stopPropagation())
  isolate(input)
  input.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); cancelTextInput(); render(); return }
    if (event.key !== 'Enter') return
    event.preventDefault()
    const text = input.value.trim()
    if (!text) { cancelTextInput(); render(); return }
    const bounds = input.getBoundingClientRect()
    cancelTextInput()
    addAnnotation({
      kind: 'text', text, label: text.slice(0, 180), rect: {
        x: bounds.x, y: bounds.y, width: Math.max(24, bounds.width), height: Math.max(24, bounds.height),
      }, color, lineWidth,
    })
  })
  input.addEventListener('blur', () => {
    if (!textInput) return
    const text = input.value.trim()
    if (!text) { cancelTextInput(); render(); return }
    const bounds = input.getBoundingClientRect()
    cancelTextInput()
    addAnnotation({
      kind: 'text', text, label: text.slice(0, 180), rect: {
        x: bounds.x, y: bounds.y, width: Math.max(24, bounds.width), height: Math.max(24, bounds.height),
      }, color, lineWidth,
    })
  })
  host.appendChild(input)
  textInput = input
  input.focus()
}

function showToast(message: string) {
  if (!toast) return
  toast.textContent = message
  toast.hidden = !message
  if (message) window.setTimeout(() => { if (toast) toast.hidden = true }, 2600)
}

function createButton(icon: string, labelKey: string, onClick: () => void, action?: string, tool?: BrowserAnnotationTool | 'shapes') {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'lsa-button'
  button.dataset.label = labelKey
  if (action) button.dataset.action = action
  if (tool) button.dataset.tool = tool
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[icon] ?? ''}</svg>`
  button.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
  return button
}

function applyLabels() {
  if (!host) return
  for (const element of host.querySelectorAll<HTMLElement>('[data-label]')) {
    const text = label(element.dataset.label!)
    if (text) {
      if (element.matches('.lsa-toolbar .lsa-button')) {
        element.dataset.tooltip = text
        element.removeAttribute('title')
      } else {
        element.title = text
      }
      element.setAttribute('aria-label', text)
    }
  }
  if (toolbar) toolbar.setAttribute('aria-label', label('toolbar'))
  if (noteInput) noteInput.placeholder = label('notePlaceholder')
  if (textInput) textInput.placeholder = label('text')
  renderToolbar()
}

function openPopover(kind: 'shapes' | 'color' | 'width') {
  if (!popover) return
  popover.replaceChildren()
  const entries: Array<{ labelKey: string; value: string; selected?: boolean; run: () => void }> = []
  if (kind === 'shapes') {
    for (const shape of ['line', 'arrow', 'rectangle', 'ellipse'] as const) {
      entries.push({ labelKey: shape, value: shape, selected: active.tool === shape, run: () => setTool(shape) })
    }
  } else if (kind === 'color') {
    for (const value of ['clay', 'red', 'blue', 'green', 'black', 'white'] as const) {
      entries.push({ labelKey: value, value, selected: color === value, run: () => { color = value; closePopover(); render() } })
    }
  } else {
    for (const value of ['thin', 'medium', 'thick', 'extra-thick'] as const) {
      entries.push({ labelKey: value, value, selected: lineWidth === value, run: () => { lineWidth = value; closePopover(); render() } })
    }
  }
  for (const entry of entries) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'lsa-popover-item'
    button.dataset.selected = entry.selected ? 'true' : 'false'
    button.title = label(entry.labelKey)
    button.setAttribute('aria-label', label(entry.labelKey))
    if (kind === 'color') {
      const swatch = document.createElement('span')
      swatch.className = 'lsa-swatch'
      swatch.style.background = colors[entry.value as BrowserAnnotationColor]
      button.appendChild(swatch)
    } else if (kind === 'width') {
      const line = document.createElement('span')
      line.className = 'lsa-line-sample'
      line.style.height = `${widths[entry.value as BrowserAnnotationLineWidth]}px`
      button.appendChild(line)
    } else {
      const icon = document.createElement('span')
      icon.innerHTML = icons.shapes
      button.appendChild(icon)
    }
    const text = document.createElement('span')
    text.textContent = label(entry.labelKey)
    button.appendChild(text)
    button.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      entry.run()
    })
    popover.appendChild(button)
  }
  popover.hidden = false
  const rect = popover.getBoundingClientRect()
  popover.style.left = `${clamp(window.innerWidth / 2 - rect.width / 2, 8, Math.max(8, window.innerWidth - rect.width - 8))}px`
  popover.style.top = `${Math.max(8, window.innerHeight - rect.height - 68)}px`
}

function buildToolbar() {
  toolbar = document.createElement('div')
  toolbar.className = 'lsa-toolbar'
  toolbar.setAttribute('role', 'toolbar')
  toolbar.dataset.label = 'toolbar'
  const select = createButton('select', 'selectElement', () => setTool('select'), undefined, 'select')
  select.dataset.show = 'always'
  const pen = createButton('pen', 'pen', () => setTool('pen'), undefined, 'pen')
  pen.dataset.show = 'always'
  const shapes = createButton('shapes', 'shapes', () => openPopover('shapes'), undefined, 'shapes')
  shapes.dataset.show = 'always'
  const text = createButton('text', 'text', () => setTool('text'), undefined, 'text')
  text.dataset.show = 'always'
  const colorButton = createButton('color', 'inkColor', () => openPopover('color'))
  colorButton.dataset.show = 'draw'
  const widthButton = createButton('width', 'lineWidth', () => openPopover('width'))
  widthButton.dataset.show = 'draw'
  const count = document.createElement('span')
  count.className = 'lsa-count'
  count.dataset.show = 'select'
  const clear = createButton('clear', 'clearAll', clearAll, 'clear')
  clear.dataset.show = 'select'
  const sendButton = createButton('send', 'send', () => { flushNote(); if (annotations.length) send({ type: 'commit' }) }, 'send')
  sendButton.dataset.show = 'select'
  const add = createButton('add', 'addToChat', () => { if (annotations.length) send({ type: 'commit' }) }, 'add')
  add.dataset.show = 'draw'
  const close = createButton('close', 'close', () => setMode(false), 'close')
  close.dataset.show = 'select draw'
  const hide = createButton('hide', 'hideTools', () => {
    active.toolsVisible = false
    setMode(false)
    render()
    sendState()
  }, 'hide')
  hide.dataset.show = 'idle'
  for (const child of [select, pen, shapes, text, colorButton, widthButton, count, clear, sendButton, add, close, hide]) {
    toolbar.appendChild(child)
  }
  isolate(toolbar)
  host?.appendChild(toolbar)
}

function buildOverlay() {
  if (mounted || !document.documentElement) return
  mounted = true
  host = document.createElement('div')
  host.id = rootId
  host.dataset.theme = theme
  hitLayer = document.createElement('div')
  hitLayer.className = 'lsa-hit'
  hoverBox = document.createElement('div')
  hoverBox.className = 'lsa-hover-box lsa-chrome'
  hoverBox.hidden = true
  selectionBox = document.createElement('div')
  selectionBox.className = 'lsa-selection-box lsa-chrome'
  selectionBox.hidden = true
  svg = svgElement('svg')
  svg.classList.add('lsa-svg')
  pins = document.createElement('div')
  pins.className = 'lsa-pins lsa-chrome'
  note = document.createElement('div')
  note.className = 'lsa-note lsa-chrome'
  note.hidden = true
  noteInput = document.createElement('input')
  noteInput.type = 'text'
  noteInput.maxLength = browserAnnotationNoteLimit
  noteInput.addEventListener('pointerdown', event => event.stopPropagation())
  isolate(noteInput)
  noteInput.addEventListener('input', () => {
    if (noteTimer !== null) window.clearTimeout(noteTimer)
    noteTimer = window.setTimeout(() => { noteTimer = null; flushNote() }, 80)
  })
  noteInput.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); closeNote(); return }
    if (event.key === 'Enter') { event.preventDefault(); flushNote(); closeNote(); renderSelection() }
  })
  const done = createButton('add', 'addToChat', () => { flushNote(); closeNote(); renderSelection() })
  note.appendChild(noteInput)
  note.appendChild(done)
  popover = document.createElement('div')
  popover.className = 'lsa-popover lsa-chrome'
  popover.hidden = true
  isolate(popover)
  toast = document.createElement('div')
  toast.className = 'lsa-toast lsa-chrome'
  toast.hidden = true
  host.append(hitLayer, hoverBox, selectionBox, svg, pins, note, popover, toast)
  document.documentElement.appendChild(host)
  buildToolbar()

  hitLayer.addEventListener('pointerdown', event => {
    if (!active.active || captureMode) return
    event.preventDefault()
    event.stopPropagation()
    closePopover()
    const point = { x: event.clientX, y: event.clientY }
    if (active.tool === 'select') {
      selectElementAt(point.x, point.y)
    } else if (active.tool === 'text') {
      openTextInput(point)
    } else {
      startDrawing(point)
      hitLayer?.setPointerCapture(event.pointerId)
    }
  })
  hitLayer.addEventListener('pointermove', event => {
    if (!active.active || captureMode) return
    if (drawing) { moveDrawing({ x: event.clientX, y: event.clientY }); return }
    if (active.tool !== 'select') return
    if (hoverFrame !== null) return
    const x = event.clientX, y = event.clientY
    hoverFrame = window.requestAnimationFrame(() => {
      hoverFrame = null
      const element = findElement(x, y)
      const bounds = element?.getBoundingClientRect()
      hoverRect = bounds && bounds.width > 0 && bounds.height > 0
        ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null
      renderHover()
    })
  })
  hitLayer.addEventListener('pointerleave', () => { hoverRect = null; renderHover() })
  hitLayer.addEventListener('pointerup', event => {
    if (drawing) {
      event.preventDefault()
      event.stopPropagation()
      finishDrawing()
    }
  })
  hitLayer.addEventListener('pointercancel', () => { drawing = null; render() })
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !active.active) return
    event.preventDefault()
    event.stopPropagation()
    if (drawing) { drawing = null; render(); return }
    if (textInput) { cancelTextInput(); render(); return }
    if (note && !note.hidden) { closeNote(); return }
    if (popover && !popover.hidden) { closePopover(); return }
    setMode(false)
  }, true)
  window.addEventListener('resize', render)
  render()
  applyLabels()
  for (const command of queuedCommands) processCommand(command)
  queuedCommands = []
  send({ type: 'ready' })
}

function processCommand(command: DesktopBrowserAnnotationCommand) {
  if (!mounted) {
    if (command.type === 'configure') { labels = command.labels; theme = command.theme }
    queuedCommands.push(command)
    return
  }
  switch (command.type) {
    case 'configure':
      labels = command.labels
      theme = command.theme
      applyLabels()
      render()
      break
    case 'set-mode': setMode(command.active); break
    case 'set-tool': setTool(command.tool); break
    case 'set-style': color = command.color; lineWidth = command.lineWidth; render(); break
    case 'set-tools-visible':
      active.toolsVisible = command.visible
      if (!command.visible) setMode(false)
      render()
      sendState()
      break
    case 'remove': removeAnnotation(command.id); break
    case 'clear': clearAll(); break
    case 'restore':
      annotations = command.annotations.slice(-desktopBrowserAnnotationLimit).map(annotation => ({ ...annotation }))
      active.selectedId = null
      nextNumber = annotations.reduce((max, annotation) => Math.max(max, annotation.number), 0) + 1
      drawing = null
      closeNote()
      cancelTextInput()
      render()
      sendState()
      break
    case 'update-note': {
      const annotation = annotations.find(item => item.id === command.id)
      if (annotation) {
        annotation.note = command.note
        if (active.selectedId === annotation.id && noteInput && document.activeElement !== noteInput) noteInput.value = command.note
        render()
      }
      break
    }
  }
}

ipcRenderer.on('in-app-browser:annotation-command', (_event, input: unknown) => {
  const command = input as DesktopBrowserAnnotationCommand
  processCommand(command)
})

ipcRenderer.on('in-app-browser:annotation-capture', (_event, requestId: string, activeCapture: boolean) => {
  if (!mounted) return
  captureMode = activeCapture
  render()
  if (activeCapture) {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      send({ type: 'capture-ready', requestId })
    }))
  }
})

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { injectStyles(); buildOverlay() }, { once: true })
} else {
  injectStyles()
  buildOverlay()
}

function injectStyles() {
  const css = `
#${rootId}{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important;color:var(--lsa-text)!important;--lsa-bg:#fff!important;--lsa-text:#0f172a!important;--lsa-muted:#64748b!important;--lsa-border:rgba(15,23,42,.14)!important;--lsa-hover:rgba(15,23,42,.06)!important;--lsa-accent:#2563eb!important;--lsa-accent-soft:rgba(37,99,235,.12)!important;--lsa-shadow:0 10px 28px rgba(15,23,42,.18)!important}
#${rootId}[data-theme=dark]{--lsa-bg:#202124!important;--lsa-text:#f8fafc!important;--lsa-muted:#a1a1aa!important;--lsa-border:rgba(255,255,255,.14)!important;--lsa-hover:rgba(255,255,255,.08)!important;--lsa-accent:#60a5fa!important;--lsa-accent-soft:rgba(96,165,250,.18)!important;--lsa-shadow:0 12px 32px rgba(0,0,0,.42)!important}
#${rootId} *{box-sizing:border-box!important}
#${rootId} .lsa-hit{position:absolute!important;inset:0!important;pointer-events:none!important;z-index:1!important}
#${rootId} .lsa-hover-box,#${rootId} .lsa-selection-box{position:absolute!important;z-index:2!important;border:2px solid var(--lsa-accent)!important;border-radius:3px!important;pointer-events:none!important;box-shadow:0 0 0 2px color-mix(in srgb,var(--lsa-accent) 18%,transparent)!important}
#${rootId} .lsa-hover-box{border-style:dashed!important;opacity:.75!important}
#${rootId} .lsa-svg{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;overflow:visible!important;pointer-events:none!important;z-index:3!important}
#${rootId} .lsa-pins{position:absolute!important;inset:0!important;z-index:5!important;pointer-events:none!important}
#${rootId} .lsa-pin{all:unset!important;position:absolute!important;left:var(--lsa-x)!important;top:var(--lsa-y)!important;width:22px!important;height:22px!important;display:grid!important;place-items:center!important;border-radius:7px!important;background:var(--lsa-accent)!important;color:#fff!important;font:600 12px/1 system-ui,sans-serif!important;box-shadow:0 2px 8px rgba(37,99,235,.35)!important;cursor:pointer!important;pointer-events:auto!important}
#${rootId}[data-mode=off] .lsa-pin{pointer-events:none!important}
#${rootId} .lsa-note{position:absolute!important;z-index:8!important;display:flex!important;align-items:center!important;gap:6px!important;padding:5px!important;border:1px solid var(--lsa-border)!important;border-radius:12px!important;background:var(--lsa-bg)!important;box-shadow:var(--lsa-shadow)!important;pointer-events:auto!important}
#${rootId} .lsa-note input{all:unset!important;flex:1!important;min-width:0!important;height:30px!important;padding:0 8px!important;color:var(--lsa-text)!important;font:13px/1.3 system-ui,sans-serif!important}
#${rootId} .lsa-note input::placeholder{color:var(--lsa-muted)!important}
#${rootId} .lsa-toolbar{position:absolute!important;left:50%!important;bottom:16px!important;transform:translateX(-50%)!important;z-index:10!important;display:flex!important;align-items:center!important;gap:2px!important;max-width:calc(100vw - 24px)!important;padding:4px!important;border:1px solid var(--lsa-border)!important;border-radius:12px!important;background:var(--lsa-bg)!important;box-shadow:var(--lsa-shadow)!important;pointer-events:auto!important}
#${rootId} .lsa-toolbar .lsa-button{position:relative!important}
#${rootId} .lsa-toolbar .lsa-button::after{content:attr(data-tooltip)!important;position:absolute!important;left:50%!important;bottom:calc(100% + 9px)!important;box-sizing:border-box!important;padding:7px 10px 8px!important;border-radius:11px!important;background:#303030!important;color:#f4f4f4!important;box-shadow:0 8px 24px rgba(0,0,0,.3),inset 0 0 0 1px rgba(255,255,255,.1)!important;font:450 13px/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important;letter-spacing:-.005em!important;white-space:nowrap!important;pointer-events:none!important;opacity:0!important;visibility:hidden!important;transform:translate(-50%,3px) scale(.985)!important;transition:opacity .1s ease,transform .1s ease,visibility 0s linear .1s!important;z-index:20!important}
#${rootId} .lsa-toolbar .lsa-button:is(:hover,:focus-visible)::after{opacity:1!important;visibility:visible!important;transform:translate(-50%,0) scale(1)!important;transition:opacity .13s cubic-bezier(.2,.75,.25,1) .28s,transform .13s cubic-bezier(.2,.75,.25,1) .28s,visibility 0s linear .28s!important}
#${rootId} .lsa-button{all:unset!important;flex:none!important;width:30px!important;height:30px!important;display:grid!important;place-items:center!important;border-radius:8px!important;color:var(--lsa-muted)!important;cursor:pointer!important}
#${rootId} .lsa-button svg{width:17px!important;height:17px!important;fill:none!important;stroke:currentColor!important;stroke-width:1.8!important;stroke-linecap:round!important;stroke-linejoin:round!important}
#${rootId} .lsa-button:hover{background:var(--lsa-hover)!important;color:var(--lsa-text)!important}
#${rootId} .lsa-button[aria-pressed=true]{background:var(--lsa-accent-soft)!important;color:var(--lsa-accent)!important}
#${rootId} .lsa-button:disabled{opacity:.38!important;cursor:default!important}
#${rootId} .lsa-button[data-action=send],#${rootId} .lsa-button[data-action=add]{width:auto!important;min-width:32px!important;padding:0 8px!important;background:var(--lsa-accent-soft)!important;color:var(--lsa-accent)!important}
#${rootId} .lsa-button[data-action=send]:disabled,#${rootId} .lsa-button[data-action=add]:disabled{background:transparent!important;color:var(--lsa-muted)!important}
#${rootId} .lsa-count{padding:0 6px!important;color:var(--lsa-muted)!important;font:11px/1 system-ui,sans-serif!important;white-space:nowrap!important}
#${rootId} .lsa-popover{position:absolute!important;z-index:11!important;display:flex!important;flex-direction:column!important;gap:2px!important;min-width:132px!important;padding:4px!important;border:1px solid var(--lsa-border)!important;border-radius:11px!important;background:var(--lsa-bg)!important;box-shadow:var(--lsa-shadow)!important;pointer-events:auto!important}
#${rootId} .lsa-popover-item{all:unset!important;display:flex!important;align-items:center!important;gap:8px!important;min-height:30px!important;padding:4px 8px!important;border-radius:7px!important;color:var(--lsa-text)!important;font:12px/1.2 system-ui,sans-serif!important;cursor:pointer!important;white-space:nowrap!important}
#${rootId} .lsa-popover-item:hover,#${rootId} .lsa-popover-item[data-selected=true]{background:var(--lsa-hover)!important}
#${rootId} .lsa-popover-item svg{width:16px!important;height:16px!important;fill:none!important;stroke:currentColor!important;stroke-width:1.8!important}
#${rootId} .lsa-swatch{width:14px!important;height:14px!important;border-radius:50%!important;box-shadow:0 0 0 1px var(--lsa-border)!important}
#${rootId} .lsa-line-sample{width:20px!important;border-radius:4px!important;background:currentColor!important}
#${rootId} .lsa-text-input{all:unset!important;position:absolute!important;left:var(--lsa-x)!important;top:var(--lsa-y)!important;z-index:9!important;min-width:180px!important;height:34px!important;padding:0 9px!important;border:1px solid var(--lsa-accent)!important;border-radius:8px!important;background:var(--lsa-bg)!important;color:var(--lsa-text)!important;font:14px/1.3 system-ui,sans-serif!important;box-shadow:var(--lsa-shadow)!important;pointer-events:auto!important}
#${rootId} .lsa-toast{position:absolute!important;left:50%!important;bottom:64px!important;transform:translateX(-50%)!important;z-index:12!important;padding:6px 10px!important;border-radius:8px!important;background:var(--lsa-text)!important;color:var(--lsa-bg)!important;font:12px/1.3 system-ui,sans-serif!important;pointer-events:none!important}
#${rootId} .lsa-toolbar[hidden],#${rootId} .lsa-note[hidden],#${rootId} .lsa-popover[hidden],#${rootId} .lsa-toast[hidden],#${rootId} .lsa-hover-box[hidden],#${rootId} .lsa-selection-box[hidden],#${rootId} .lsa-button[hidden],#${rootId} .lsa-count[hidden]{display:none!important}
#${rootId}[data-capture=true] .lsa-chrome,#${rootId}[data-capture=true] .lsa-hit,#${rootId}[data-capture=true] .lsa-toolbar,#${rootId}[data-capture=true] .lsa-popover,#${rootId}[data-capture=true] .lsa-toast,#${rootId}[data-capture=true] .lsa-pins{display:none!important}
#${rootId}[data-capture=true] .lsa-note:not([hidden]){display:flex!important;opacity:0!important;pointer-events:none!important}
#${rootId}[data-capture=true] .lsa-element-outline{display:none!important}
@media (prefers-reduced-motion:reduce){#${rootId} .lsa-toolbar .lsa-button::after{transition:none!important;transform:translate(-50%,0)!important}}
`
  try { webFrame.insertCSS(css) } catch { /* Page CSP can reject the fallback, not the inserted sheet. */ }
  const style = document.createElement('style')
  style.textContent = css
  ;(document.head || document.documentElement).appendChild(style)
}

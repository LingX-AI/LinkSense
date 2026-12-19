import { ipcRenderer, webFrame } from 'electron'
import { desktopFontPlatform, editorFontChannel, registerWindowsFont } from '../shared/desktop-fonts'
import desktopDensity from '../shared/desktop-density.css?raw'
import editorStyles from './inline-editor.css?raw'

// No privileged API is exposed to the page. Only preferences are copied to
// the editor's temporary, isolated storage before the Web application boots.
function preference(key: string): string | undefined {
  const prefix = '--linksense-editor-' + key + '='
  return process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
}

function installEditorFonts() {
  const platform = desktopFontPlatform(navigator.platform)
  if (!platform) return
  const root = document.documentElement
  root.dataset.desktopOs = platform
  if (platform !== 'windows') return

  // The Web editor may restore its language after DOMContentLoaded. Read the
  // font at most once for this document, even across settings navigation.
  const load = () => {
    if (root.lang !== 'zh-CN') return
    observer.disconnect()
    void ipcRenderer.invoke(editorFontChannel).then((bytes: unknown) => {
      if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer)) {
        throw new Error('Missing editor font')
      }
      registerWindowsFont(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    }).catch(() => console.warn('OPPO Sans unavailable, using Windows system fonts'))
  }
  const observer = new MutationObserver(load)
  observer.observe(root, { attributes: true, attributeFilter: ['lang'] })
  load()
}

if (process.isMainFrame && (location.protocol === 'https:' || location.protocol === 'http:')) {
  const language = preference('language')
  const theme = preference('theme')
  if (language && theme) {
    sessionStorage.setItem('linksense.desktopEditor', '1')
    localStorage.setItem('linksense.language', language)
    localStorage.setItem('linksense.theme', theme)
    // Apply the same sizing before the editor mounts, including on older instances.
    window.addEventListener('DOMContentLoaded', installEditorFonts, { once: true })
    webFrame.insertCSS(desktopDensity + '\n' + editorStyles)
    // The page can answer a pending leave request, but never receives a port
    // or an IPC capability. Only the current request can be answered.
    let pending: MessagePort | undefined
    function decide(allow: boolean) {
      pending?.postMessage(allow)
      pending?.close()
      pending = undefined
    }
    window.addEventListener('linksense:settings:decision', event => {
      if (event instanceof CustomEvent && typeof event.detail === 'boolean') decide(event.detail)
    })
    ipcRenderer.on('linksense:settings:leave', event => {
      decide(false)
      pending = event.ports[0]
      const leave = new Event('linksense:settings:leave', { cancelable: true })
      if (window.dispatchEvent(leave)) decide(true)
      else pending?.postMessage('confirming')
    })
    ipcRenderer.on('linksense:settings:select', (_event, destination: string) => {
      const url = URL.parse(destination)
      if (!url || url.origin !== location.origin) return
      const selection = new CustomEvent('linksense:settings', {
        detail: url.pathname, cancelable: true,
      })
      // During boot the settings router may not have mounted yet.
      if (window.dispatchEvent(selection)) location.replace(url.href)
    })
  }
}

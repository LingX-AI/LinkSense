import { app, Menu, nativeImage, Tray } from 'electron'
import { readFileSync } from 'node:fs'
import appIconPath from './assets/macos-icon-1024.png?asset'
import trayIconPath from './assets/tray-template.png?asset'
import trayIconRetinaPath from './assets/tray-template@2x.png?asset'

/** Brand assets are bundled by electron-vite, including in development. */
export function createDesktopShell(showWindow: () => void) {
  const icon = nativeImage.createFromPath(appIconPath)
  if (icon.isEmpty()) throw new Error('LinkSense application icon is missing')
  if (process.platform === 'darwin') app.dock?.setIcon(icon)

  const trayImage = process.platform === 'darwin'
    ? nativeImage.createFromBuffer(readFileSync(trayIconPath))
    : icon.resize({ width: 24, height: 24 })
  if (process.platform === 'darwin') {
    // Asset hashing breaks automatic @2x pairing, so register both pixel grids explicitly.
    if (trayImage.isEmpty()) throw new Error('LinkSense menu bar icon is missing')
    trayImage.addRepresentation({ scaleFactor: 2, buffer: readFileSync(trayIconRetinaPath) })
    trayImage.setTemplateImage(true)
  }

  const tray = new Tray(trayImage)
  tray.setToolTip('LinkSense')
  const menu = Menu.buildFromTemplate([
    { label: 'Open LinkSense', click: showWindow },
    { type: 'separator' },
    { label: 'Quit LinkSense', click: () => app.quit() },
  ])
  tray.setContextMenu(menu)
  // Like v1, clicking the menu bar icon also brings the app forward.
  tray.on('click', showWindow)
  return { icon, tray, trayImage, menu, dispose: () => tray.destroy() }
}

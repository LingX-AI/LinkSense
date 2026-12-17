import { app, Menu, nativeImage, Tray } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import appIconPath from './assets/macos-icon-1024.png?asset'
import trayIconPath from './assets/tray-template.png?asset'
import trayIconRetinaPath from './assets/tray-template@2x.png?asset'

/** Brand assets are bundled by electron-vite, including in development. */
export function createDesktopShell(showWindow: () => void) {
  const icon = nativeImage.createFromPath(appIconPath)
  if (icon.isEmpty()) throw new Error('LinkSense application icon is missing')
  if (process.platform === 'darwin') app.dock?.setIcon(icon)

  let trayImage: Electron.NativeImage
  if (process.platform === 'darwin') {
    const sourcePath = app.isPackaged ? join(process.resourcesPath, 'tray-template.png') : trayIconPath
    trayImage = nativeImage.createFromPath(sourcePath)
    if (trayImage.isEmpty()) throw new Error('LinkSense menu bar icon is missing')
    if (!app.isPackaged && !trayImage.getScaleFactors().includes(2)) {
      trayImage.addRepresentation({ scaleFactor: 2, buffer: readFileSync(trayIconRetinaPath) })
    }
    trayImage.setTemplateImage(true)
  } else {
    const sourcePath = app.isPackaged ? join(process.resourcesPath, 'tray.png') : appIconPath
    const source = nativeImage.createFromPath(sourcePath)
    if (source.isEmpty()) throw new Error('LinkSense tray icon is missing')
    trayImage = source.resize({ width: 16, height: 16, quality: 'best' })
    trayImage.addRepresentation({
      scaleFactor: 2,
      buffer: source.resize({ width: 32, height: 32, quality: 'best' }).toPNG(),
    })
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

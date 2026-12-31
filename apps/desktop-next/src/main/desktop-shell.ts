import { app, Menu, nativeImage, Tray } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import appIconPath from './assets/macos-icon-1024.png?asset'
import trayIconPath from './assets/tray-template.png?asset'
import trayIconRetinaPath from './assets/tray-template@2x.png?asset'
import { trayQuitItem } from './quit'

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

  let tray: Tray | null = null
  return {
    icon,
    trayImage,
    getTray: () => tray,
    setTrayEnabled(enabled: boolean) {
      if (!enabled) {
        tray?.destroy()
        tray = null
        return
      }
      if (tray) return
      tray = new Tray(trayImage)
      tray.setToolTip('LinkSense')
      tray.on('click', showWindow)
      const quit = trayQuitItem(process.platform, app.getLocale())
      if (quit) tray.setContextMenu(Menu.buildFromTemplate([quit]))
    },
    dispose: () => {
      tray?.destroy()
      tray = null
    },
  }
}

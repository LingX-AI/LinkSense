import { desktopFontPlatform, registerWindowsFont, windowsFontFile } from '../../shared/desktop-fonts'
import { readThemePreference, resolveThemePreference } from './theme'

const platform = desktopFontPlatform(navigator.platform)
if (platform) document.documentElement.dataset.desktopOs = platform
if (platform === 'windows') registerWindowsFont('url("./' + windowsFontFile + '")')

const resolved = resolveThemePreference(
  readThemePreference(),
  window.matchMedia('(prefers-color-scheme: dark)').matches,
)

document.documentElement.dataset.theme = resolved
document.documentElement.style.colorScheme = resolved

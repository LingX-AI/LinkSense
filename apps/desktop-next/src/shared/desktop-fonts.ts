export const windowsFontFile = 'OPPO Sans 4.0.ttf'
export const editorFontChannel = 'linksense:editor:font'

export function desktopFontPlatform(platform: string): 'mac' | 'windows' | undefined {
  if (platform.startsWith('Mac')) return 'mac'
  if (platform.startsWith('Win')) return 'windows'
  return undefined
}

// The local renderer uses a URL so Chromium only reads the font when the
// selected language needs it. The sandboxed editor receives no file URL.
export function registerWindowsFont(source: string | Uint8Array<ArrayBuffer>): void {
  const face = new FontFace('LinkSense OPPO Sans', source, { weight: '100 700', display: 'swap' })
  document.fonts.add(face)
  void face.loaded.catch(() => console.warn('OPPO Sans unavailable, using Windows system fonts'))
}

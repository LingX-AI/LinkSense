export const desktopWorkbenchPath = "/desktop/workbench"
export const desktopLocalPath = `${desktopWorkbenchPath}/local`
// Cloud tasks use the same paths and identifiers as the Web app.
export const desktopCloudPath = "/conversations/new"
export const desktopSettingsPath = "/settings/desktop"

export function isDesktopTaskPath(pathname: string): boolean {
  return /^(?:\/desktop\/workbench\/local(?:\/[^/]+)?|\/conversations\/[^/]+)$/u.test(
    pathname
  )
}

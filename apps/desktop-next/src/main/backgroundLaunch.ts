export const BACKGROUND_LAUNCH_ENV = 'LINKSENSE_BACKGROUND_LAUNCH'

/**
 * Automated GUI smoke runs must never pull focus away from whatever the
 * developer or CI machine is doing. Launching with the app's window shown
 * inactively keeps the window capturable while leaving the foreground alone.
 */
export function isBackgroundLaunch(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[BACKGROUND_LAUNCH_ENV]
  return value === '1' || value === 'true'
}

export type WindowShowMode = 'focus' | 'inactive'

export function windowShowMode(background = isBackgroundLaunch()): WindowShowMode {
  return background ? 'inactive' : 'focus'
}
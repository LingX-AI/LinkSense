import { readThemePreference, resolveThemePreference } from './theme'

const resolved = resolveThemePreference(
  readThemePreference(),
  window.matchMedia('(prefers-color-scheme: dark)').matches,
)

document.documentElement.dataset.theme = resolved
document.documentElement.style.colorScheme = resolved

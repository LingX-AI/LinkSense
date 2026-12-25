import type { TFunction } from 'i18next'
import { cloudAgentName } from './taskStart.ts'

const extraKeys: Partial<Record<string, readonly string[]>> = {
  general: ['appearance.language', 'settings.notifications.title', 'settings.menuBar.title', 'settings.menuBar.showIcon', 'settings.webGeneral'],
  connection: ['settings.linksense.serverUrlAria', 'settings.linksense.desktopSignIn'],
  device: [
    'settings.computer.heading', 'settings.computer.accessibility',
    'settings.computer.screenRecording', 'settings.computer.automation',
    'settings.localProviders.heading', 'settings.codexCapabilities.heading',
  ],
}

const extraTerms: Partial<Record<string, readonly string[]>> = {
  device: [...Object.keys(cloudAgentName), ...Object.values(cloudAgentName), 'Claude Code', 'MCP', 'Skills'],
}

/** Searchable text for one settings category: title, description, and known keywords. */
export function settingsSearchText(category: string, t: TFunction): string {
  return [
    t(`settings.categories.${category}`),
    t(`settings.categoryDescription.${category}`),
    ...(extraKeys[category] ?? []).map(key => t(key)),
    ...(extraTerms[category] ?? []),
  ].join(' ')
}

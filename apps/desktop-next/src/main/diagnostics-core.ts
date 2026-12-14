import { resolveLocale, type SupportedLocale } from './locale.ts'

import type { ComputerPermissionState } from '../shared/protocol'

export type DiagnosticPermission = ComputerPermissionState

export interface DiagnosticsSnapshot {
  appVersion: string
  platform: string
  arch: string
  codexVersion: string | null
  linkSenseConfigured: boolean
  linkSenseSignedIn: boolean
  cloudTasks: boolean
  relayActive: boolean
  serverModelConfigured: boolean
  localProviderConfigured: boolean
  notificationSupported: boolean
  computer: {
    available: boolean
    version: string | null
    permissions: {
      accessibility: DiagnosticPermission
      screenRecording: DiagnosticPermission
      automation: DiagnosticPermission
    }
  }
}

export interface DiagnosticReport {
  appVersion: string
  platform: string
  arch: string
  codex: {
    version: string | null
    runtime: 'native'
    isolatedHome: true
  }
  linkSense: {
    configured: boolean
    signedIn: boolean
    cloudTasks: boolean
  }
  models: {
    relayActive: boolean
    serverModelConfigured: boolean
    localProviderConfigured: boolean
  }
  computer: {
    available: boolean
    version: string | null
    permissions: {
      accessibility: DiagnosticPermission
      screenRecording: DiagnosticPermission
      automation: DiagnosticPermission
    }
  }
  notifications: {
    supported: boolean
  }
  update: {
    source: 'github-desktop'
  }
}

/**
 * The export contract is fixed and content-free: no URLs, account/task IDs,
 * paths, prompts, commands, model output, credentials or logs.
 */
export function buildDiagnosticReport(
  snapshot: DiagnosticsSnapshot,
): DiagnosticReport {
  return {
    appVersion: snapshot.appVersion,
    platform: snapshot.platform,
    arch: snapshot.arch,
    codex: {
      version: snapshot.codexVersion,
      runtime: 'native',
      isolatedHome: true,
    },
    linkSense: {
      configured: snapshot.linkSenseConfigured,
      signedIn: snapshot.linkSenseSignedIn,
      cloudTasks: snapshot.cloudTasks,
    },
    models: {
      relayActive: snapshot.relayActive,
      serverModelConfigured: snapshot.serverModelConfigured,
      localProviderConfigured: snapshot.localProviderConfigured,
    },
    computer: {
      available: snapshot.computer.available,
      version: snapshot.computer.version,
      permissions: {
        accessibility: snapshot.computer.permissions.accessibility,
        screenRecording: snapshot.computer.permissions.screenRecording,
        automation: snapshot.computer.permissions.automation,
      },
    },
    notifications: {
      supported: snapshot.notificationSupported,
    },
    update: {
      source: 'github-desktop',
    },
  }
}

type MenuKey = 'help' | 'exportDiagnostics' | 'exportFailed'

const menuMessages: Record<SupportedLocale, Record<MenuKey, string>> = {
  'zh-CN': {
    help: '帮助',
    exportDiagnostics: '导出诊断…',
    exportFailed: '诊断导出失败',
  },
  'en-US': {
    help: 'Help',
    exportDiagnostics: 'Export Diagnostics…',
    exportFailed: 'Diagnostics export failed',
  },
  'es-ES': {
    help: 'Ayuda',
    exportDiagnostics: 'Exportar diagnóstico…',
    exportFailed: 'No se pudo exportar el diagnóstico',
  },
  'pt-BR': {
    help: 'Ajuda',
    exportDiagnostics: 'Exportar diagnóstico…',
    exportFailed: 'Falha ao exportar o diagnóstico',
  },
  'fr-FR': {
    help: 'Aide',
    exportDiagnostics: 'Exporter les diagnostics…',
    exportFailed: 'Échec de l’export des diagnostics',
  },
  'ja-JP': {
    help: 'ヘルプ',
    exportDiagnostics: '診断情報を書き出す…',
    exportFailed: '診断情報を書き出せませんでした',
  },
}

export function diagnosticsMenuLabel(locale: string, key: MenuKey): string {
  return menuMessages[resolveLocale(locale)][key]
}

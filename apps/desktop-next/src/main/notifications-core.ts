import { resolveLocale, type SupportedLocale } from './locale.ts'

import type { NotificationKind } from '../shared/notification-preferences.ts'

const messages: Record<SupportedLocale, Record<NotificationKind, string>> = {
  'zh-CN': {
    approval: '有任务在等待你的确认',
    completed: '本地任务已完成',
  },
  'en-US': {
    approval: 'A task is waiting for your approval',
    completed: 'A local task completed',
  },
  'es-ES': {
    approval: 'Una tarea espera tu aprobación',
    completed: 'Una tarea local ha finalizado',
  },
  'pt-BR': {
    approval: 'Uma tarefa aguarda sua aprovação',
    completed: 'Uma tarefa local foi concluída',
  },
  'fr-FR': {
    approval: 'Une tâche attend votre approbation',
    completed: 'Une tâche locale est terminée',
  },
  'ja-JP': {
    approval: 'タスクの承認待ちです',
    completed: 'ローカルタスクが完了しました',
  },
}

/** User-visible notification copy. It never contains task content or paths. */
export function notificationBody(locale: string, kind: NotificationKind): string {
  return messages[resolveLocale(locale)][kind]
}

export interface NativeNotification {
  show(): void
  close(): void
  on(event: 'click', listener: () => void): void
}

export interface NotificationController {
  approval(id: string, taskId: string): void
  resolve(id: string): void
  completed(taskId: string): void
  dismissCompleted(taskId: string): void
  closeAll(): void
}

export interface NotificationOptions {
  title: string
  body: string
  silent: boolean
}

export function createNotificationController(options: {
  isFocused: () => boolean
  showWindow: () => void
  openTask?: (taskId: string) => void
  locale: () => string
  supported: () => boolean
  enabled: (kind: NotificationKind) => boolean
  create: (options: NotificationOptions) => NativeNotification
}): NotificationController {
  const active = new Map<string, NativeNotification>()

  const close = (key: string) => {
    const notification = active.get(key)
    if (!notification) return
    active.delete(key)
    notification.close()
  }

  const show = (key: string, kind: NotificationKind, taskId: string) => {
    if (!options.supported() || !options.enabled(kind) || options.isFocused()) return
    close(key)
    const notification = options.create({
      title: 'LinkSense',
      body: notificationBody(options.locale(), kind),
      silent: true,
    })
    notification.on('click', () => {
      close(key)
      options.showWindow()
      if (taskId) options.openTask?.(taskId)
    })
    active.set(key, notification)
    notification.show()
  }

  return {
    approval: (id, taskId) => show(`approval:${id}`, 'approval', taskId),
    resolve: id => close(`approval:${id}`),
    completed: taskId => show(`completed:${taskId}`, 'completed', taskId),
    dismissCompleted: taskId => close(`completed:${taskId}`),
    closeAll: () => {
      for (const notification of active.values()) notification.close()
      active.clear()
    },
  }
}

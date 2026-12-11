export type NotificationKind = 'approval' | 'completed'

const messages: Record<string, Record<NotificationKind, string>> = {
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

function normalizedLocale(value: string): string {
  const language = value.trim().toLowerCase().split(/[-_]/u, 1)[0]
  switch (language) {
    case 'zh':
      return 'zh-CN'
    case 'es':
      return 'es-ES'
    case 'pt':
      return 'pt-BR'
    case 'fr':
      return 'fr-FR'
    case 'ja':
      return 'ja-JP'
    default:
      return 'en-US'
  }
}

/** User-visible notification copy. It never contains task content or paths. */
export function notificationBody(locale: string, kind: NotificationKind): string {
  return messages[normalizedLocale(locale)]?.[kind] ?? messages['en-US']![kind]
}

export interface NativeNotification {
  show(): void
  close(): void
  on(event: 'click', listener: () => void): void
}

export interface NotificationController {
  approval(id: string): void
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
  locale: () => string
  supported: () => boolean
  create: (options: NotificationOptions) => NativeNotification
}): NotificationController {
  const active = new Map<string, NativeNotification>()

  const close = (key: string) => {
    const notification = active.get(key)
    if (!notification) return
    active.delete(key)
    notification.close()
  }

  const show = (key: string, kind: NotificationKind) => {
    if (!options.supported() || options.isFocused()) return
    close(key)
    const notification = options.create({
      title: 'LinkSense',
      body: notificationBody(options.locale(), kind),
      silent: true,
    })
    notification.on('click', () => {
      close(key)
      options.showWindow()
    })
    active.set(key, notification)
    notification.show()
  }

  return {
    approval: id => show(`approval:${id}`, 'approval'),
    resolve: id => close(`approval:${id}`),
    completed: taskId => show(`completed:${taskId}`, 'completed'),
    dismissCompleted: taskId => close(`completed:${taskId}`),
    closeAll: () => {
      for (const notification of active.values()) notification.close()
      active.clear()
    },
  }
}

import { app, Notification } from 'electron'
import {
  createNotificationController,
  type NotificationController,
} from './notifications-core'

export type { NotificationController } from './notifications-core'

export function createSystemNotificationController(options: {
  isFocused: () => boolean
  showWindow: () => void
  openTask?: (taskId: string) => void
}): NotificationController {
  return createNotificationController({
    ...options,
    locale: () => app.getLocale(),
    supported: () => Notification.isSupported(),
    create: value => new Notification(value),
  })
}

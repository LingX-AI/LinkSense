export const notificationKinds = ['approval', 'completed'] as const
export type NotificationKind = typeof notificationKinds[number]
export type NotificationPreferences = Record<NotificationKind, boolean>

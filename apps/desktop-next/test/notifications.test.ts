import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NotificationKind } from '../src/shared/notification-preferences.ts'
import { loadNotificationPreferences, saveNotificationPreferences } from '../src/main/notification-preferences.ts'

import {
  createNotificationController,
  notificationBody,
} from '../src/main/notifications-core.ts'

class FakeNotification {
  static instances: FakeNotification[] = []
  readonly options: { title: string; body: string; silent: boolean }
  shown = 0
  closed = 0
  private click: (() => void) | null = null

  constructor(options: { title: string; body: string; silent: boolean }) {
    this.options = options
    FakeNotification.instances.push(this)
  }

  show(): void {
    this.shown += 1
  }

  close(): void {
    this.closed += 1
  }

  on(event: 'click', listener: () => void): void {
    if (event === 'click') this.click = listener
  }

  clickNow(): void {
    this.click?.()
  }
}

function setup(options: {
  focused?: boolean
  supported?: boolean
  locale?: string
  enabled?: (kind: NotificationKind) => boolean
} = {}) {
  FakeNotification.instances = []
  let windowShown = 0
  const openedTasks: string[] = []
  const controller = createNotificationController({
    isFocused: () => options.focused === true,
    showWindow: () => {
      windowShown += 1
    },
    openTask: taskId => {
      openedTasks.push(taskId)
    },
    supported: () => options.supported !== false,
    enabled: kind => options.enabled?.(kind) ?? true,
    locale: () => options.locale ?? 'en-US',
    create: value => new FakeNotification(value),
  })
  return {
    controller,
    notifications: FakeNotification.instances,
    shown: () => windowShown,
    openedTasks,
  }
}

test('notification copy supports Chinese and English and falls back to English', () => {
  assert.equal(notificationBody('zh-CN', 'approval'), '有任务在等待你的确认')
  assert.equal(notificationBody('en-GB', 'completed'), 'A local task completed')
  assert.equal(notificationBody('es-MX', 'approval'), 'A task is waiting for your approval')
  assert.equal(notificationBody('pt-PT', 'completed'), 'A local task completed')
  assert.equal(notificationBody('fr-CA', 'approval'), 'A task is waiting for your approval')
  assert.equal(notificationBody('ja-JP', 'completed'), 'A local task completed')
  assert.equal(notificationBody('ko-KR', 'approval'), 'A task is waiting for your approval')
})

test('notifications are suppressed while the window is focused', () => {
  const { controller, notifications } = setup({ focused: true })
  controller.approval('request-1', 'task-1')
  controller.completed('task-1')
  assert.equal(notifications.length, 0)
})

test('an approval notification focuses the app and opens its task when clicked', () => {
  const { controller, notifications, shown, openedTasks } = setup()
  controller.approval('request-1', 'task-1')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]?.options.title, 'LinkSense')
  assert.equal(notifications[0]?.options.silent, true)
  notifications[0]?.clickNow()
  assert.equal(shown(), 1)
  assert.deepEqual(openedTasks, ['task-1'])
  assert.equal(notifications[0]?.closed, 1)
})

test('resolving an approval closes its notification', () => {
  const { controller, notifications } = setup()
  controller.approval('request-1', 'task-1')
  controller.resolve('request-1')
  assert.equal(notifications[0]?.closed, 1)
  controller.resolve('request-1')
  assert.equal(notifications[0]?.closed, 1)
})

test('completion notifications are replaced and can be dismissed by a new turn', () => {
  const { controller, notifications } = setup()
  controller.completed('task-1')
  const first = notifications[0]!
  controller.completed('task-1')
  assert.equal(first.closed, 1)
  assert.equal(notifications.length, 2)
  controller.dismissCompleted('task-1')
  assert.equal(notifications[1]?.closed, 1)
})

test('unsupported platforms never create a notification', () => {
  const { controller, notifications } = setup({ supported: false })
  controller.approval('request-1', 'task-1')
  controller.completed('task-1')
  assert.equal(notifications.length, 0)
})

test('a device preference suppresses only its own notification kind', () => {
  const { controller, notifications } = setup({ enabled: kind => kind !== 'approval' })
  controller.approval('request-1', 'task-1')
  controller.completed('task-1')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]?.options.body, notificationBody('en-US', 'completed'))
})

test('notification preferences keep current defaults for existing installations and persist changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'linksense-notification-preferences-'))
  try {
    assert.deepEqual(loadNotificationPreferences(directory), { approval: true, completed: true })
    saveNotificationPreferences(directory, { approval: false, completed: true })
    assert.deepEqual(loadNotificationPreferences(directory), { approval: false, completed: true })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

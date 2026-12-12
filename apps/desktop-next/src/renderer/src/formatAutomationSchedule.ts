import type { TFunction } from 'i18next'

import type { LinkSenseAutomationSchedule } from '../../shared/automations'

function weekday(t: TFunction, day: number): string {
  return t(`automations.weekdays.${day}`, { defaultValue: String(day) })
}

function month(t: TFunction, monthOfYear: number): string {
  return t(`automations.months.${monthOfYear}`, {
    defaultValue: String(monthOfYear),
  })
}

/** Localized human summary of an automation cadence, without the time zone. */
export function formatAutomationSchedule(
  schedule: LinkSenseAutomationSchedule,
  t: TFunction,
): string {
  switch (schedule.frequency) {
    case 'hourly':
      return t('automations.schedule.hourly', {
        count: schedule.interval,
        minute: String(schedule.minute).padStart(2, '0'),
      })
    case 'daily':
      return t('automations.schedule.daily', {
        count: schedule.interval,
        time: schedule.time,
      })
    case 'weekly':
      return t('automations.schedule.weekly', {
        count: schedule.interval,
        days: schedule.weekdays.map((day) => weekday(t, day)).join(', '),
        time: schedule.time,
      })
    case 'monthly':
      return t('automations.schedule.monthly', {
        count: schedule.interval,
        day: schedule.day_of_month,
        time: schedule.time,
      })
    case 'yearly':
      return t('automations.schedule.yearly', {
        count: schedule.interval,
        date: t('automations.monthDay', {
          month: month(t, schedule.month_of_year),
          day: schedule.day_of_month,
        }),
        time: schedule.time,
      })
  }
}

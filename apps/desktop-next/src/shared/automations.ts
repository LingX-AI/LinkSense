export type LinkSenseAutomationStatus = 'active' | 'paused'

export type LinkSenseAutomationRunStatus =
  | 'dispatching'
  | 'queued'
  | 'started'
  | 'failed'

export interface LinkSenseAutomationScheduleBase {
  interval: number
  time_zone: string
}

export type LinkSenseAutomationSchedule =
  | (LinkSenseAutomationScheduleBase & { frequency: 'hourly'; minute: number })
  | (LinkSenseAutomationScheduleBase & { frequency: 'daily'; time: string })
  | (LinkSenseAutomationScheduleBase & {
      frequency: 'weekly'
      weekdays: number[]
      time: string
    })
  | (LinkSenseAutomationScheduleBase & {
      frequency: 'monthly'
      day_of_month: number
      time: string
    })
  | (LinkSenseAutomationScheduleBase & {
      frequency: 'yearly'
      month_of_year: number
      day_of_month: number
      time: string
    })

export interface LinkSenseAutomation {
  id: string
  title: string
  status: LinkSenseAutomationStatus
  conversation: {
    id: string
    title: string
  }
  schedule: LinkSenseAutomationSchedule
  next_run_at: string | null
  expires_on: string | null
  last_run_at: string | null
  last_run_status: LinkSenseAutomationRunStatus | null
  last_error_code: string | null
  created_at: string
  updated_at: string
}

export interface LinkSenseAutomationListResult {
  items: LinkSenseAutomation[]
}

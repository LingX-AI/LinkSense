import {
  ArchiveIcon, BotIcon, CloudIcon, FileKey2Icon, GaugeIcon, LockKeyholeIcon, MessageSquareTextIcon,
  MessagesSquareIcon, MonitorCogIcon, RefreshCwIcon, ServerCogIcon, ShieldCheckIcon,
  SlidersHorizontalIcon, SparklesIcon, SunMoonIcon, UserRoundIcon, VenetianMaskIcon,
  type LucideIcon,
} from 'lucide-react'
import type { LinkSenseAccountSettings } from '../../shared/linksense'

export const personalSettings = [
  'general', 'profile', 'quota', 'personalization', 'appearance', 'security',
  'privacyMasking', 'sensitiveData', 'credentials', 'mcp', 'channels', 'archived', 'feedback',
] as const satisfies readonly (LinkSenseAccountSettings | 'general' | 'appearance')[]

export const desktopSettings = ['connection', 'models', 'device', 'updates'] as const

export type SettingsCategory = typeof personalSettings[number] | typeof desktopSettings[number]

export const settingsIcons = {
  connection: CloudIcon,
  models: BotIcon,
  device: MonitorCogIcon,
  updates: RefreshCwIcon,
  general: SlidersHorizontalIcon,
  profile: UserRoundIcon,
  quota: GaugeIcon,
  personalization: SparklesIcon,
  appearance: SunMoonIcon,
  security: ShieldCheckIcon,
  privacyMasking: VenetianMaskIcon,
  sensitiveData: LockKeyholeIcon,
  credentials: FileKey2Icon,
  mcp: ServerCogIcon,
  channels: MessagesSquareIcon,
  archived: ArchiveIcon,
  feedback: MessageSquareTextIcon,
} satisfies Record<SettingsCategory, LucideIcon>

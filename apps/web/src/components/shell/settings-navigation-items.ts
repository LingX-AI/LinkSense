import {
  ArchiveIcon,
  BotIcon,
  BrainIcon,
  ChartNoAxesCombinedIcon,
  CpuIcon,
  FileKey2Icon,
  GaugeIcon,
  HeartPulseIcon,
  LibraryBigIcon,
  LockKeyholeIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PlugIcon,
  PuzzleIcon,
  RefreshCwIcon,
  ServerCogIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SunMoonIcon,
  UserRoundIcon,
  UserRoundCogIcon,
  UsersRoundIcon,
  VenetianMaskIcon,
  type LucideIcon,
} from "lucide-react"

export type SettingsNavigationItem = {
  to: string
  activePaths?: readonly string[]
  labelKey: string
  descriptionKey: string
  icon: LucideIcon
}

export const personalSettingsItems: SettingsNavigationItem[] = [
  {
    to: "/settings/general",
    labelKey: "settings.general",
    descriptionKey: "settings.generalDescription",
    icon: SlidersHorizontalIcon,
  },
  {
    to: "/settings/profile",
    labelKey: "settings.profile",
    descriptionKey: "settings.profileDescription",
    icon: UserRoundIcon,
  },
  {
    to: "/settings/quota",
    labelKey: "personalQuota.title",
    descriptionKey: "personalQuota.description",
    icon: GaugeIcon,
  },
  {
    to: "/settings/personalization",
    labelKey: "settings.personalization",
    descriptionKey: "settings.personalizationDescription",
    icon: SparklesIcon,
  },
  {
    to: "/settings/appearance",
    labelKey: "settings.appearance",
    descriptionKey: "settings.appearanceDescription",
    icon: SunMoonIcon,
  },
  {
    to: "/settings/security",
    labelKey: "settings.security",
    descriptionKey: "settings.securityDescription",
    icon: ShieldCheckIcon,
  },
  {
    to: "/settings/mask",
    labelKey: "settings.privacyMasking",
    descriptionKey: "settings.privacyMaskingDescription",
    icon: VenetianMaskIcon,
  },
  {
    to: "/settings/sensitive-data",
    labelKey: "sensitiveData.title",
    descriptionKey: "sensitiveData.userDescription",
    icon: LockKeyholeIcon,
  },
  {
    to: "/settings/credentials",
    labelKey: "settings.credentials",
    descriptionKey: "settings.credentialsDescription",
    icon: FileKey2Icon,
  },
  {
    to: "/settings/mcp",
    labelKey: "settings.mcp",
    descriptionKey: "settings.mcpDescription",
    icon: ServerCogIcon,
  },
  {
    to: "/settings/weixin",
    labelKey: "settings.channelAccess",
    descriptionKey: "settings.channelAccessDescription",
    icon: MessagesSquareIcon,
  },
  {
    to: "/archived",
    labelKey: "nav.archived",
    descriptionKey: "settings.archivedDescription",
    icon: ArchiveIcon,
  },
  {
    to: "/settings/feedback",
    labelKey: "myFeedback.title",
    descriptionKey: "myFeedback.description",
    icon: MessageSquareTextIcon,
  },
]

export const administratorItems: SettingsNavigationItem[] = [
  {
    to: "/admin/users",
    activePaths: ["/admin/groups", "/admin/users"],
    labelKey: "nav.usersAndGroups",
    descriptionKey: "settings.usersAndGroupsDescription",
    icon: UsersRoundIcon,
  },
  {
    to: "/admin/roles",
    labelKey: "nav.roles",
    descriptionKey: "settings.rolesDescription",
    icon: UserRoundCogIcon,
  },
  {
    to: "/admin/capabilities",
    labelKey: "nav.adminCapabilities",
    descriptionKey: "settings.adminCapabilitiesDescription",
    icon: PuzzleIcon,
  },
  {
    to: "/admin/connectors",
    labelKey: "adminConnections.title",
    descriptionKey: "adminConnections.description",
    icon: PlugIcon,
  },
  {
    to: "/admin/knowledge-bases",
    activePaths: ["/admin/knowledge-bases", "/admin/knowledge-sources"],
    labelKey: "nav.adminKnowledgeBases",
    descriptionKey: "settings.adminKnowledgeBasesDescription",
    icon: LibraryBigIcon,
  },
  {
    to: "/admin/organization-memory",
    labelKey: "organizationMemory.title",
    descriptionKey: "organizationMemory.adminDescription",
    icon: BrainIcon,
  },
  {
    to: "/admin/default-agent",
    labelKey: "admin.aiHarness.title",
    descriptionKey: "admin.aiHarness.description",
    icon: CpuIcon,
  },
  {
    to: "/admin/models",
    labelKey: "settings.modelSettings",
    descriptionKey: "settings.modelSettingsDescription",
    icon: BotIcon,
  },
  {
    to: "/admin/quotas",
    labelKey: "quotaManagement.title",
    descriptionKey: "quotaManagement.description",
    icon: GaugeIcon,
  },
  {
    to: "/admin/usage",
    labelKey: "nav.usage",
    descriptionKey: "settings.usageDescription",
    icon: ChartNoAxesCombinedIcon,
  },
  {
    to: "/admin/settings",
    labelKey: "settings.systemSettings",
    descriptionKey: "settings.systemSettingsDescription",
    icon: Settings2Icon,
  },
  {
    to: "/admin/sensitive-data",
    labelKey: "sensitiveData.title",
    descriptionKey: "sensitiveData.adminDescription",
    icon: LockKeyholeIcon,
  },
  {
    to: "/admin/health",
    labelKey: "settings.systemHealth",
    descriptionKey: "settings.systemHealthDescription",
    icon: HeartPulseIcon,
  },
  {
    to: "/admin/feedback",
    labelKey: "nav.feedback",
    descriptionKey: "settings.feedbackDescription",
    icon: MessageSquareTextIcon,
  },
  {
    to: "/admin/audit",
    labelKey: "nav.audit",
    descriptionKey: "settings.auditDescription",
    icon: UserRoundCogIcon,
  },
  {
    to: "/admin/system-update",
    labelKey: "settings.systemUpdate",
    descriptionKey: "settings.systemUpdateDescription",
    icon: RefreshCwIcon,
  },
]

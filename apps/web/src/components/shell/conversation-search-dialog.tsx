import type { ReactNode } from "react"
import { useDeferredValue, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { connectionListSchema, projectListSchema } from "@linksense/shared"
import type { Connection, Project, WebSite } from "@linksense/shared"
import {
  GlobeIcon,
  LoaderCircleIcon,
  PlugIcon,
  ServerCogIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useLocation, useNavigate } from "react-router-dom"
import { z } from "zod"

import { apiRequest } from "@/api/client"
import {
  applicationSchema,
  automationListSchema,
  capabilitySummarySchema,
  conversationSchema,
  mcpServerSchema,
  paginatedSchema,
  type Application,
  type Automation,
  type CapabilitySummary,
  type Conversation,
} from "@/api/contracts"
import { useAuth } from "@/app/auth-state"
import { useProductName } from "@/app/product-branding"
import { CapabilityIcon } from "@/components/capabilities/capability-icon"
import { ConversationDevelopmentIcon } from "@/components/shell/conversation-development-icon"
import { FileTypeIcon } from "@/components/media/file-type-icon"
import {
  administratorItems,
  personalSettingsItems,
  type SettingsNavigationItem,
} from "@/components/shell/settings-navigation-items"
import { conversationSettingsReturnState } from "@/components/shell/settings-return-navigation"
import { Button } from "@/components/ui/button"
import { DesignIcon } from "@/components/ui/design-icon"
import { HeaderIcon } from "@/components/ui/header-icon-button"
import { DialogClose } from "@/components/ui/dialog"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { ApplicationIconDisplay } from "@/features/applications/application-icon"
import { defaultApplicationIcon } from "@/features/applications/application-icon-default"
import { capabilityPresentation } from "@/features/capabilities/built-in-presentation"
import { capabilityCenterPath } from "@/features/capabilities/capability-center-navigation"
import { conversationPath } from "@/features/conversations/conversation-navigation"
import { listKnowledgeBases } from "@/features/knowledge-bases/knowledge-base-api"
import type { KnowledgeBase } from "@/features/knowledge-bases/knowledge-base-contracts"
import { ProjectIcon } from "@/features/projects/project-icon"
import {
  getTaskArtifacts,
  type TaskArtifact,
} from "@/features/task-artifacts/task-artifact-api"
import { listWebSites } from "@/features/web-sites/api"
import { normalizeLanguage } from "@/i18n"
import { formatFileSize, formatRelativeDate } from "@/i18n/date"
import { shouldAutoFocusOnDesktop } from "@/lib/responsive"
import { cn } from "@/lib/utils"

type McpServerSummary = z.infer<typeof mcpServerSchema>

type GlobalSearchResults = {
  conversations: Conversation[]
  applications: Application[]
  sites: WebSite[]
  automations: Automation[]
  projects: Project[]
  knowledgeBases: KnowledgeBase[]
  artifacts: TaskArtifact[]
  plugins: CapabilitySummary[]
  skills: CapabilitySummary[]
  mcpServers: McpServerSummary[]
  connections: Connection[]
}

const searchResultLimit = 6
const resourceSearchMaxLength = 240
const knowledgeSearchMaxLength = 160
const searchResultLineIconClassName = "size-4 shrink-0"
const searchResultMediaIconClassName = "size-4 shrink-0"
const searchResultCapabilityIconClassName = "size-4 shrink-0 rounded"
const mcpServerListSchema = z.strictObject({
  items: z.array(mcpServerSchema),
})

function matchesSearch(
  query: string,
  ...values: Array<string | null | undefined>
) {
  const normalized = query.toLocaleLowerCase()
  if (!normalized) return true
  return values.some((value) => value?.toLocaleLowerCase().includes(normalized))
}

export function ConversationSearchDialog({
  open,
  onOpenChange,
  onNavigate,
  focusOnOpen = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onNavigate?: () => void
  focusOnOpen?: boolean
}) {
  const { t, i18n } = useTranslation()
  const { user } = useAuth()
  const productName = useProductName()
  const location = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = useState("")
  const searchInputRef = useRef<HTMLInputElement>(null)
  const deferredQuery = useDeferredValue(query.trim())
  const archived = location.pathname.startsWith("/archived")
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"

  const results = useQuery({
    queryKey: ["global-search", archived, deferredQuery],
    enabled: open,
    queryFn: ({ signal }) =>
      getGlobalSearchResults({
        archived,
        search: deferredQuery,
        signal,
      }),
  })

  const data = results.data
  const isActiveAdmin = user?.role === "admin" && user.status === "active"
  const settingsResults = useMemo(() => {
    const normalized = deferredQuery.toLocaleLowerCase()
    if (!normalized) return []
    const items: SettingsNavigationItem[] = isActiveAdmin
      ? [...personalSettingsItems, ...administratorItems]
      : personalSettingsItems
    return items
      .filter((item) =>
        `${t(item.labelKey)} ${t(item.descriptionKey)}`
          .toLocaleLowerCase()
          .includes(normalized)
      )
      .slice(0, searchResultLimit)
  }, [deferredQuery, isActiveAdmin, t])
  const automationResults = (data?.automations ?? [])
    .filter((automation) =>
      matchesSearch(deferredQuery, automation.title, automation.instruction)
    )
    .slice(0, searchResultLimit)
  const projectResults = (data?.projects ?? [])
    .filter((project) => matchesSearch(deferredQuery, project.name))
    .slice(0, searchResultLimit)
  const mcpServerResults = (data?.mcpServers ?? [])
    .map((server) => ({
      server,
      description:
        server.transport === "streamable_http"
          ? server.url
          : [server.command, ...server.args].join(" "),
    }))
    .filter(({ server, description }) =>
      matchesSearch(deferredQuery, server.name, description)
    )
    .slice(0, searchResultLimit)
  const connectionResults = (data?.connections ?? [])
    .filter((connection) =>
      matchesSearch(
        deferredQuery,
        t(`connections.${connection.provider}`),
        t(`connections.${connection.provider}Description`),
        connection.account_name
      )
    )
    .slice(0, searchResultLimit)

  const hasResults =
    (data?.conversations.length ?? 0) > 0 ||
    (data?.applications.length ?? 0) > 0 ||
    (data?.sites.length ?? 0) > 0 ||
    automationResults.length > 0 ||
    projectResults.length > 0 ||
    (data?.knowledgeBases.length ?? 0) > 0 ||
    (data?.artifacts.length ?? 0) > 0 ||
    (data?.plugins.length ?? 0) > 0 ||
    (data?.skills.length ?? 0) > 0 ||
    mcpServerResults.length > 0 ||
    connectionResults.length > 0 ||
    settingsResults.length > 0

  const closeSearch = () => {
    onOpenChange(false)
    setQuery("")
    onNavigate?.()
  }

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen)
    if (!nextOpen) setQuery("")
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t("conversation.searchTitle")}
      description={t("conversation.searchPlaceholder")}
      initialFocus={() =>
        focusOnOpen || shouldAutoFocusOnDesktop()
          ? searchInputRef.current
          : false
      }
      className="conversation-search-dialog top-1/2 max-h-[calc(100svh_-_2rem)] w-[calc(100%_-_1.5rem)] max-w-[600px]! -translate-y-1/2 gap-0 rounded-xl! border border-border bg-[var(--app-popover)] p-0 shadow-[var(--app-dialog-shadow)] ring-0"
    >
      <Command
        label={t("conversation.searchTitle")}
        shouldFilter={false}
        className="conversation-search-command rounded-xl bg-transparent p-0 [&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0 [&_[data-slot=input-group-addon]]:hidden [&_[data-slot=input-group]]:h-10! [&_[data-slot=input-group]]:rounded-none! [&_[data-slot=input-group]]:border-transparent! [&_[data-slot=input-group]]:bg-transparent! [&_[data-slot=input-group]]:shadow-none! [&_[data-slot=input-group]]:focus-within:border-transparent! [&_[data-slot=input-group]]:focus-within:ring-0! [&_[data-slot=input-group]]:hover:border-transparent!"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 px-3.5 focus-within:bg-muted/20">
          <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            <HeaderIcon name="search" className="size-4" />
          </span>
          <CommandInput
            ref={searchInputRef}
            value={query}
            onValueChange={setQuery}
            placeholder={t("conversation.searchPlaceholder")}
            className="h-10 min-w-0 border-0 bg-transparent p-0 text-sm font-normal shadow-none outline-none focus-visible:ring-0 forced-colors:focus-visible:outline-solid"
          />
          <DialogClose
            onKeyDown={(event) => {
              // cmdk treats bubbling Enter as selecting the current result.
              if (event.key === "Enter") event.stopPropagation()
            }}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("common.close")}
              />
            }
          >
            <HeaderIcon name="close" className="size-4" />
          </DialogClose>
        </div>
        <div className="h-px shrink-0 bg-divider" aria-hidden="true" />
        <CommandList className="max-h-[min(60svh,22.5rem)]! p-1.5">
          {results.isLoading && (
            <div
              className="flex min-h-28 items-center justify-center gap-2 px-4 text-[length:var(--app-font-12)] text-[var(--app-muted)]"
              role="status"
            >
              <LoaderCircleIcon
                className="size-3.5 animate-spin"
                aria-hidden="true"
              />
              {t("common.loading")}
            </div>
          )}
          {results.isError && settingsResults.length === 0 && (
            <p
              className="flex min-h-28 items-center justify-center px-4 py-8 text-center text-[length:var(--app-font-12)] text-[var(--destructive)]"
              role="alert"
            >
              {t("conversation.unavailable")}
            </p>
          )}
          {!results.isLoading && !results.isError && !hasResults && (
            <CommandEmpty className="flex min-h-28 items-center justify-center px-4 py-8 text-[length:var(--app-font-12)] font-normal text-[var(--app-muted)]">
              {t("conversation.searchEmpty")}
            </CommandEmpty>
          )}
          {!results.isLoading && !results.isError && results.data && (
            <>
              {results.data.conversations.length > 0 && (
                <SearchResultGroup heading={t("conversation.title")}>
                  {results.data.conversations.map((conversation) => (
                    <SearchResultItem
                      key={`conversation:${conversation.id}`}
                      value={`conversation:${conversation.id}`}
                      title={conversation.title || t("conversation.untitled")}
                      icon={
                        conversation.application_development_role ? (
                          <ConversationDevelopmentIcon
                            role={conversation.application_development_role}
                            className={cn(
                              searchResultLineIconClassName,
                              "[&>[data-slot=avatar]]:size-full"
                            )}
                          />
                        ) : (
                          <HeaderIcon
                            name="message"
                            className={searchResultLineIconClassName}
                            aria-hidden="true"
                          />
                        )
                      }
                      metadata={
                        <time dateTime={conversation.updated_at}>
                          {formatRelativeDate(
                            conversation.updated_at,
                            language
                          )}
                        </time>
                      }
                      onSelect={() => {
                        navigate(conversationPath(conversation))
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {results.data.knowledgeBases.length > 0 && (
                <SearchResultGroup heading={t("library.tabs.knowledge")}>
                  {results.data.knowledgeBases.map((knowledgeBase) => {
                    const supportingText =
                      knowledgeBase.description ||
                      t(
                        knowledgeBase.is_owner
                          ? "knowledge.ownerNamedSelf"
                          : "knowledge.ownerNamed",
                        { name: knowledgeBase.owner.name }
                      )

                    return (
                      <SearchResultItem
                        key={`knowledge-base:${knowledgeBase.id}`}
                        value={`knowledge-base:${knowledgeBase.id}`}
                        title={knowledgeBase.name}
                        description={supportingText}
                        icon={
                          <DesignIcon
                            name="knowledge"
                            className={searchResultLineIconClassName}
                            aria-hidden="true"
                          />
                        }
                        metadata={t("knowledge.documentCount", {
                          count: knowledgeBase.document_count,
                        })}
                        onSelect={() => {
                          navigate(`/knowledge-bases/${knowledgeBase.id}`)
                          closeSearch()
                        }}
                      />
                    )
                  })}
                </SearchResultGroup>
              )}

              {results.data.artifacts.length > 0 && (
                <SearchResultGroup heading={t("library.tabs.artifacts")}>
                  {results.data.artifacts.map((artifact) => (
                    <SearchResultItem
                      key={`artifact:${artifact.id}`}
                      value={`artifact:${artifact.id}`}
                      title={artifact.filename}
                      description={artifact.task.title}
                      icon={
                        <FileTypeIcon
                          filename={artifact.filename}
                          mimeType={artifact.mime_type}
                          className={searchResultMediaIconClassName}
                        />
                      }
                      metadata={formatFileSize(artifact.size, language)}
                      onSelect={() => {
                        const parameters = new URLSearchParams({
                          tab: "artifacts",
                          search: artifact.filename,
                        })
                        navigate(`/knowledge-bases?${parameters.toString()}`)
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {results.data.plugins.length > 0 && (
                <CapabilitySearchResultGroup
                  heading={t("marketplace.catalogTabs.plugin")}
                  capabilities={results.data.plugins}
                  type="plugin"
                  search={deferredQuery}
                  productName={productName}
                  onSelect={(path) => {
                    navigate(path)
                    closeSearch()
                  }}
                />
              )}

              {results.data.skills.length > 0 && (
                <CapabilitySearchResultGroup
                  heading={t("marketplace.catalogTabs.skill")}
                  capabilities={results.data.skills}
                  type="skill"
                  search={deferredQuery}
                  productName={productName}
                  onSelect={(path) => {
                    navigate(path)
                    closeSearch()
                  }}
                />
              )}

              {results.data.applications.length > 0 && (
                <SearchResultGroup
                  heading={t("marketplace.catalogTabs.application")}
                >
                  {results.data.applications.map((application) => (
                    <SearchResultItem
                      key={`application:${application.id}`}
                      value={`application:${application.id}`}
                      title={application.name}
                      description={application.description}
                      metadata={application.owner.name}
                      icon={
                        <ApplicationIconDisplay
                          icon={application.icon ?? defaultApplicationIcon}
                          compact
                          className={searchResultLineIconClassName}
                        />
                      }
                      onSelect={() => {
                        const parameters = new URLSearchParams({
                          section: "application",
                          scope: "personal",
                          app_search: application.name,
                        })
                        if (!application.is_owner) {
                          parameters.set("app_scope", "shared")
                        }
                        navigate(`/capabilities?${parameters}`)
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {results.data.sites.length > 0 && (
                <SearchResultGroup heading={t("webSites.title")}>
                  {results.data.sites.map((site) => (
                    <SearchResultItem
                      key={`site:${site.id}`}
                      value={`site:${site.id}`}
                      title={site.name}
                      description={site.description}
                      metadata={t(`webSites.status.${site.status}`)}
                      icon={
                        <GlobeIcon
                          className={searchResultLineIconClassName}
                          aria-hidden="true"
                        />
                      }
                      onSelect={() => {
                        const parameters = new URLSearchParams({
                          section: "application",
                          scope: "personal",
                          app_scope: "sites",
                          site: site.id,
                        })
                        if (deferredQuery)
                          parameters.set("site_search", deferredQuery)
                        navigate(`/capabilities?${parameters}`)
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {automationResults.length > 0 && (
                <SearchResultGroup heading={t("nav.automations")}>
                  {automationResults.map((automation) => (
                    <SearchResultItem
                      key={`automation:${automation.id}`}
                      value={`automation:${automation.id}`}
                      title={automation.title}
                      description={automation.instruction}
                      metadata=""
                      icon={
                        <DesignIcon
                          name="automations"
                          className={searchResultLineIconClassName}
                        />
                      }
                      onSelect={() => {
                        navigate(`/automations?automation=${automation.id}`)
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {projectResults.length > 0 && (
                <SearchResultGroup heading={t("nav.projects")}>
                  {projectResults.map((project) => (
                    <SearchResultItem
                      key={`project:${project.id}`}
                      value={`project:${project.id}`}
                      title={project.name}
                      metadata=""
                      icon={
                        <ProjectIcon
                          icon={project.icon}
                          color={project.color}
                          open
                          className={searchResultLineIconClassName}
                        />
                      }
                      onSelect={() => {
                        navigate("/conversations/new", {
                          state: { newTaskProjectId: project.id },
                        })
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {mcpServerResults.length > 0 && (
                <SearchResultGroup heading={t("marketplace.catalogTabs.mcp")}>
                  {mcpServerResults.map(({ server, description }) => (
                    <SearchResultItem
                      key={`mcp-server:${server.id}`}
                      value={`mcp-server:${server.id}`}
                      title={server.name}
                      description={description}
                      metadata={
                        server.transport === "streamable_http"
                          ? "HTTP"
                          : "stdio"
                      }
                      icon={
                        <ServerCogIcon
                          className={searchResultLineIconClassName}
                          aria-hidden="true"
                        />
                      }
                      onSelect={() => {
                        navigate(
                          `/capabilities?section=mcp&scope=personal&search=${encodeURIComponent(server.name)}`
                        )
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}

              {connectionResults.length > 0 && (
                <SearchResultGroup
                  heading={t("marketplace.catalogTabs.connector")}
                >
                  {connectionResults.map((connection) => (
                    <SearchResultItem
                      key={`connection:${connection.provider}`}
                      value={`connection:${connection.provider}`}
                      title={t(`connections.${connection.provider}`)}
                      description={t(
                        `connections.${connection.provider}Description`
                      )}
                      metadata={t(`connections.${connection.status}`)}
                      icon={
                        <PlugIcon
                          className={searchResultLineIconClassName}
                          aria-hidden="true"
                        />
                      }
                      onSelect={() => {
                        navigate(
                          `/capabilities?section=connector&scope=personal&connector=${connection.provider}`
                        )
                        closeSearch()
                      }}
                    />
                  ))}
                </SearchResultGroup>
              )}
            </>
          )}
          {settingsResults.length > 0 && (
            <SearchResultGroup heading={t("common.settings")}>
              {settingsResults.map((item) => {
                const Icon = item.icon
                return (
                  <SearchResultItem
                    key={`settings:${item.to}`}
                    value={`settings:${item.to}`}
                    title={t(item.labelKey)}
                    description={t(item.descriptionKey)}
                    metadata=""
                    icon={
                      <Icon
                        className={searchResultLineIconClassName}
                        aria-hidden="true"
                      />
                    }
                    onSelect={() => {
                      navigate(item.to, {
                        state: conversationSettingsReturnState(location),
                      })
                      closeSearch()
                    }}
                  />
                )
              })}
            </SearchResultGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}

function SearchResultItem({
  value,
  title,
  description,
  icon,
  metadata,
  onSelect,
}: {
  value: string
  title: string
  description?: string | null
  icon: ReactNode
  metadata: ReactNode
  onSelect: () => void
}) {
  const id = `search-result-${value}`

  return (
    <CommandItem
      value={value}
      aria-labelledby={`${id}-title`}
      aria-describedby={
        description ? `${id}-description ${id}-metadata` : `${id}-metadata`
      }
      className={cn(
        "conversation-search-result gap-2 rounded-md! px-2 py-1 font-normal data-selected:bg-accent/60 [&>svg:last-child]:hidden",
        description ? "min-h-12" : "min-h-9 pointer-coarse:min-h-10"
      )}
      onSelect={onSelect}
    >
      <span
        data-slot="search-result-icon"
        className="flex size-5 shrink-0 items-center justify-center text-black dark:text-foreground"
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span
            id={`${id}-title`}
            className="min-w-0 flex-1 truncate text-[length:var(--app-ui-font-size)] leading-[var(--app-line-20)] font-normal [text-spacing-trim:trim-start]"
            title={title}
          >
            {title}
          </span>
          <span
            id={`${id}-metadata`}
            className="w-24 max-w-[32%] shrink-0 truncate text-right text-[length:var(--app-font-12)] leading-[var(--app-line-18)] font-normal text-muted-foreground tabular-nums"
          >
            {metadata}
          </span>
        </span>
        {description && (
          <span
            id={`${id}-description`}
            className="truncate text-[length:var(--app-font-12)] leading-[var(--app-line-18)] font-normal text-muted-foreground"
            title={description}
          >
            {description}
          </span>
        )}
      </span>
    </CommandItem>
  )
}

function SearchResultGroup({
  heading,
  children,
}: {
  heading: string
  children: ReactNode
}) {
  return (
    <CommandGroup
      heading={heading}
      className="p-0 [&_[cmdk-group-items]]:space-y-0 **:[[cmdk-group-heading]]:px-9 **:[[cmdk-group-heading]]:py-1 **:[[cmdk-group-heading]]:text-[length:var(--app-font-12)] **:[[cmdk-group-heading]]:leading-[var(--app-line-18)] **:[[cmdk-group-heading]]:font-normal **:[[cmdk-group-heading]]:text-muted-foreground"
    >
      {children}
    </CommandGroup>
  )
}

function CapabilitySearchResultGroup({
  heading,
  capabilities,
  type,
  search,
  productName,
  onSelect,
}: {
  heading: string
  capabilities: CapabilitySummary[]
  type: CapabilitySummary["type"]
  search: string
  productName: string
  onSelect: (path: string) => void
}) {
  const { t } = useTranslation()

  return (
    <SearchResultGroup heading={heading}>
      {capabilities.map((capability) => {
        const presentation = capabilityPresentation(capability, t, productName)
        const sourceLabel = capability.is_builtin
          ? t("capability.builtIn")
          : capability.source_type === "marketplace"
            ? t("marketplace.storeOrigin")
            : capability.source_type === "clawhub"
              ? t("clawHub.origin")
              : t(`capability.sourceTypes.${capability.source_type}`)
        const target = capabilityCenterPath({
          section: type,
          scope: "personal",
          search: search || presentation.name,
        })

        return (
          <SearchResultItem
            key={`${type}:${capability.id}`}
            value={`${type}:${capability.id}`}
            title={presentation.name}
            description={presentation.description}
            metadata={sourceLabel}
            icon={
              <CapabilityIcon
                type={capability.type}
                logoUrl={capability.logo_url}
                className={searchResultCapabilityIconClassName}
              />
            }
            onSelect={() => onSelect(target)}
          />
        )
      })}
    </SearchResultGroup>
  )
}

async function getGlobalSearchResults({
  archived,
  search,
  signal,
}: {
  archived: boolean
  search: string
  signal?: AbortSignal
}): Promise<GlobalSearchResults> {
  const searchQuery = search || undefined
  const withinSearchLimit = <T,>(
    maximumLength: number,
    load: () => Promise<T>
  ) => (search.length <= maximumLength ? load() : Promise.resolve(undefined))
  const searchCapabilities = (type: CapabilitySummary["type"]) =>
    withinSearchLimit(resourceSearchMaxLength, () =>
      apiRequest("/capabilities", {
        schema: paginatedSchema(capabilitySummarySchema),
        query: {
          view: "managed",
          type,
          search: searchQuery,
          limit: searchResultLimit,
        },
        signal,
      })
    )
  const sources = await Promise.allSettled([
    withinSearchLimit(resourceSearchMaxLength, () =>
      apiRequest("/conversations", {
        schema: paginatedSchema(conversationSchema),
        query: { archived, search: searchQuery, limit: searchResultLimit },
        signal,
      })
    ),
    withinSearchLimit(resourceSearchMaxLength, () =>
      apiRequest("/applications", {
        schema: paginatedSchema(applicationSchema),
        query: { scope: "all", search: searchQuery, limit: searchResultLimit },
        signal,
      })
    ),
    withinSearchLimit(resourceSearchMaxLength, () =>
      listWebSites({ search: searchQuery, limit: searchResultLimit, signal })
    ),
    apiRequest("/automations", { schema: automationListSchema, signal }),
    apiRequest("/projects", { schema: projectListSchema, signal }),
    withinSearchLimit(knowledgeSearchMaxLength, () =>
      listKnowledgeBases({
        lifecycle: "active",
        scope: "all",
        search: searchQuery,
        limit: searchResultLimit,
        signal,
      })
    ),
    withinSearchLimit(resourceSearchMaxLength, () =>
      getTaskArtifacts({
        search: searchQuery,
        limit: searchResultLimit,
        signal,
      })
    ),
    searchCapabilities("plugin"),
    searchCapabilities("skill"),
    apiRequest("/mcp-servers", { schema: mcpServerListSchema, signal }),
    apiRequest("/connections", { schema: connectionListSchema, signal }),
  ])
  const failure = sources.find((source) => source.status === "rejected")
  if (
    failure &&
    sources.every(
      (source) => source.status === "rejected" || source.value === undefined
    )
  ) {
    throw failure.reason
  }

  const [
    conversations,
    applications,
    sites,
    automations,
    projects,
    knowledgeBases,
    artifacts,
    plugins,
    skills,
    mcpServers,
    connections,
  ] = sources

  return {
    conversations: pageItems(conversations),
    applications: pageItems(applications),
    sites: pageItems(sites),
    automations: pageItems(automations),
    projects: projects.status === "fulfilled" ? projects.value : [],
    knowledgeBases: pageItems(knowledgeBases),
    artifacts: pageItems(artifacts),
    plugins: pageItems(plugins),
    skills: pageItems(skills),
    mcpServers: pageItems(mcpServers),
    connections: pageItems(connections),
  }
}

function pageItems<T>(
  result: PromiseSettledResult<{ items: T[] } | undefined>
): T[] {
  return result.status === "fulfilled" ? (result.value?.items ?? []) : []
}

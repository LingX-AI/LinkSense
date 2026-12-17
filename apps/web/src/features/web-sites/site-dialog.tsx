import { useId, useRef, useState } from "react"
import {
  CopyIcon,
  GlobeIcon,
  Link2Icon,
  LockIcon,
  LockOpenIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import {
  webSiteCreateSchema,
  webSiteSchema,
  webSiteUpdateSchema,
  webSitePasscodeSchema,
  webSiteSlugSchema,
  type WebSite,
} from "@linksense/shared"
import { getErrorMessage } from "@/api/error-message"
import { StatusBanner } from "@/components/feedback/status-banner"
import { notify } from "@/components/feedback/notification"
import { FieldShell } from "@/components/forms/form-field"
import { PasswordInput } from "@/components/forms/password-input"
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupOption,
} from "@/components/ui/radio-group"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { normalizeLanguage } from "@/i18n"
import { formatDateTime } from "@/i18n/date"
import { copyTextToClipboard } from "@/lib/clipboard"
import {
  createWebSite,
  deleteWebSite,
  getWebSiteSources,
  publishWebSite,
  updateWebSite,
  webSiteKeys,
} from "./api"
import { SiteTargetPicker } from "./site-target-picker"

export type WebSiteSourceFile = {
  conversationId: string
  fileId: string
  name: string
}
export type SiteAction =
  | { kind: "share"; source: WebSiteSourceFile }
  | { kind: "edit" | "publish" | "delete"; site: WebSite }
export type SiteLookup =
  | { kind: "loading" }
  | { kind: "error"; error: Error; retry: () => void }
  | { kind: "ready"; site: WebSite | null; refreshing?: boolean }
export function SiteDialog({
  action,
  onClose,
  portalContainer,
  lookup,
  returnFocus,
}: {
  action: SiteAction
  onClose: (updated?: WebSite) => void
  portalContainer?: HTMLElement | null
  lookup?: SiteLookup
  returnFocus?: HTMLElement
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage) ?? "zh-CN"
  const client = useQueryClient()
  const id = useId()
  const formId = `${id}-form`
  const inFlight = useRef(false)
  const [name, setName] = useState(
    action.kind === "share"
      ? action.source.name.replace(/\.html?$/iu, "")
      : action.site.name
  )
  const [description, setDescription] = useState(
    action.kind === "share" ? "" : action.site.description
  )
  const [slug, setSlug] = useState(
    action.kind === "share"
      ? ""
      : action.kind === "edit" &&
          webSiteSchema.shape.id.safeParse(action.site.slug).success
        ? ""
        : action.site.slug
  )
  const [passcode, setPasscode] = useState("")
  const [removePasscode, setRemovePasscode] = useState(false)
  const [analytics, setAnalytics] = useState(
    action.kind === "edit" ? action.site.analytics_enabled : false
  )
  const [publishMode, setPublishMode] = useState<"new" | "update">("new")
  const [selectedSite, setSelectedSite] = useState<WebSite | null>(null)
  const [fileId, setFileId] = useState("")
  const [result, setResult] = useState<WebSite | null>(null)
  const [showUpdateOther, setShowUpdateOther] = useState(false)
  const lookupPending = lookup?.kind === "loading"
  const lookupRefreshing = lookup?.kind === "ready" && lookup.refreshing
  const lookupError = lookup?.kind === "error" ? lookup.error : null
  const existingSite = lookup?.kind === "ready" ? lookup.site : null
  const viewingExisting = Boolean(existingSite && !showUpdateOther && !result)
  const visibleResult = result ?? (viewingExisting ? existingSite : null)
  const sources = useQuery({
    queryKey: webSiteKeys.sources(
      action.kind === "publish" ? action.site.id : ""
    ),
    enabled: action.kind === "publish",
    queryFn: ({ signal }) =>
      getWebSiteSources(
        action.kind === "publish" ? action.site.id : "",
        signal
      ),
  })
  const updating =
    action.kind === "publish" ||
    (action.kind === "share" && publishMode === "update")
  const metadata = { name, description, ...(slug.trim() ? { slug } : {}) }
  const passcodeUpdate = removePasscode
    ? { passcode: null }
    : passcode.trim()
      ? { passcode: passcode.trim() }
      : {}
  const slugUpdate = slug.trim() ? { slug: slug.trim() } : {}
  const analyticsUpdate =
    action.kind === "edit" && analytics !== action.site.analytics_enabled
      ? { analytics }
      : {}
  const analyticsLocked =
    action.kind === "edit" && action.site.status !== "published" && !analytics
  const sourceItems = (sources.data ?? []).map((file, index) => ({
    value: file.id,
    label: t(
      action.kind === "publish" && file.id === action.site.source_file_id
        ? "webSites.currentSource"
        : index === 0
          ? "webSites.latestSource"
          : "webSites.datedSource",
      { name: file.filename, date: formatDateTime(file.created_at, language) }
    ),
  }))
  const valid =
    action.kind === "share"
      ? lookupPending || lookupRefreshing || lookupError || viewingExisting
        ? false
        : publishMode === "update"
          ? Boolean(selectedSite)
          : publishMode === "new" &&
            webSiteCreateSchema.safeParse({
              ...metadata,
              conversation_id: action.source.conversationId,
              file_id: action.source.fileId,
            }).success
      : action.kind === "edit"
        ? webSiteUpdateSchema.safeParse({
            name,
            description,
            ...slugUpdate,
            ...passcodeUpdate,
            ...analyticsUpdate,
          }).success
        : action.kind === "publish"
          ? Boolean(fileId)
          : true
  const mutation = useMutation({
    mutationFn: async (): Promise<WebSite | null> => {
      if (action.kind === "share")
        return publishMode === "new"
          ? createWebSite(
              webSiteCreateSchema.parse({
                ...metadata,
                conversation_id: action.source.conversationId,
                file_id: action.source.fileId,
              })
            )
          : selectedSite
            ? publishWebSite(selectedSite.id, action.source.fileId)
            : Promise.reject(new Error(t("webSites.selectExistingSite")))
      if (action.kind === "edit") {
        const settings = webSiteUpdateSchema.parse({
          name,
          description,
          ...slugUpdate,
          ...passcodeUpdate,
        })
        if (analyticsUpdate.analytics !== true)
          return updateWebSite(action.site.id, {
            ...settings,
            ...analyticsUpdate,
          })
        const hasSettingsChange =
          settings.name !== action.site.name ||
          settings.description !== action.site.description ||
          (settings.slug !== undefined && settings.slug !== action.site.slug) ||
          settings.passcode !== undefined
        const saved = hasSettingsChange
          ? await updateWebSite(action.site.id, settings)
          : null
        try {
          return await updateWebSite(action.site.id, { analytics: true })
        } catch (error) {
          if (!saved) throw error
          notify.error(getErrorMessage(error, t))
          return saved
        }
      }
      if (action.kind === "publish")
        return publishWebSite(action.site.id, fileId)
      await deleteWebSite(action.site.id)
      return null
    },
    onSuccess: async (site) => {
      await client.invalidateQueries({ queryKey: webSiteKeys.all })
      if (site && (action.kind === "share" || action.kind === "publish"))
        setResult(site)
      else onClose(site ?? undefined)
    },
    onSettled: () => {
      inFlight.current = false
    },
  })
  const copy = async () => {
    if (!visibleResult) return
    try {
      await copyTextToClipboard(
        visibleResult.url ??
          new URL(visibleResult.url_path, window.location.origin).href
      )
      notify.success(t("webSites.copied"))
    } catch {
      notify.error(t("webSites.copyFailed"))
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose()
      }}
    >
      <DialogContent
        variant="workspace"
        showCloseButton={false}
        portalContainer={portalContainer ?? undefined}
        finalFocus={returnFocus ? () => returnFocus : undefined}
        className="max-h-[calc(100dvh_-_2rem)] grid-rows-[minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-150"
      >
        <form
          id={formId}
          className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain"
          onSubmit={(event) => {
            event.preventDefault()
            if (valid && !inFlight.current) {
              inFlight.current = true
              mutation.mutate()
            }
          }}
        >
          <DialogHeader className="items-start gap-2 px-6 pt-6 pb-5 text-left">
            <DialogTitle
              className={action.kind === "delete" ? "pr-8 text-base" : "pr-8"}
            >
              {t(
                viewingExisting
                  ? visibleResult?.status === "disabled"
                    ? "webSites.alreadyDisabledTitle"
                    : "webSites.alreadyPublishedTitle"
                  : result
                    ? updating || result.status === "disabled"
                      ? "webSites.updatedTitle"
                      : "webSites.publishedTitle"
                    : `webSites.dialog.${action.kind}`
              )}
            </DialogTitle>
            <DialogDescription className="text-sm leading-[var(--app-line-22)]">
              {t(
                viewingExisting
                  ? visibleResult?.status === "disabled"
                    ? "webSites.alreadyDisabledDescription"
                    : "webSites.alreadyPublishedDescription"
                  : result
                    ? result.status === "disabled"
                      ? "webSites.stillDisabled"
                      : updating
                        ? "webSites.updatedDescription"
                        : "webSites.publishedDescription"
                    : action.kind === "delete"
                      ? "webSites.deleteDescription"
                      : action.kind === "edit"
                        ? "webSites.editDescription"
                        : updating
                          ? "webSites.updateDescription"
                          : "webSites.shareDescription"
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-w-0 flex-col gap-5 px-6 pb-6">
            {mutation.error && (
              <StatusBanner variant="error">
                {getErrorMessage(mutation.error, t)}
              </StatusBanner>
            )}
            {lookupPending ? (
              <div
                className="flex items-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner />
                {t("common.loading")}
              </div>
            ) : lookupError ? (
              <div className="flex flex-col items-start gap-3">
                <StatusBanner variant="error">
                  {getErrorMessage(lookupError, t)}
                </StatusBanner>
                <Button
                  type="button"
                  variant="outline"
                  onClick={lookup?.kind === "error" ? lookup.retry : undefined}
                >
                  {t("common.retry")}
                </Button>
              </div>
            ) : visibleResult ? (
              <FieldShell id={`${id}-url`} label={t("webSites.url")}>
                <Input
                  id={`${id}-url`}
                  readOnly
                  value={
                    visibleResult.url ??
                    new URL(visibleResult.url_path, window.location.origin).href
                  }
                />
                {viewingExisting && (
                  <Button
                    type="button"
                    variant="link"
                    className="self-start px-0"
                    onClick={() => {
                      setPublishMode("update")
                      setShowUpdateOther(true)
                    }}
                  >
                    {t("webSites.updateAnotherSite")}
                  </Button>
                )}
              </FieldShell>
            ) : (
              <FieldGroup className="gap-5">
                {action.kind === "share" && !existingSite && (
                  <FieldSet>
                    <FieldLegend
                      id={`${id}-mode-label`}
                      variant="label"
                      required
                    >
                      {t("webSites.publishMode")}
                    </FieldLegend>
                    <RadioGroup
                      name={`${id}-mode`}
                      aria-labelledby={`${id}-mode-label`}
                      aria-required="true"
                      value={publishMode}
                      disabled={mutation.isPending}
                      onValueChange={(value) => {
                        if (value === "new" || value === "update") {
                          setPublishMode(value)
                          setSelectedSite(null)
                        }
                      }}
                    >
                      <RadioGroupOption
                        htmlFor={`${id}-new`}
                        className="flex-1"
                      >
                        <RadioGroupItem id={`${id}-new`} value="new" />
                        <span>{t("webSites.newSite")}</span>
                      </RadioGroupOption>
                      <RadioGroupOption
                        htmlFor={`${id}-update`}
                        className="flex-1"
                      >
                        <RadioGroupItem id={`${id}-update`} value="update" />
                        <span>{t("webSites.updateExisting")}</span>
                      </RadioGroupOption>
                    </RadioGroup>
                  </FieldSet>
                )}
                {action.kind === "share" && publishMode === "update" && (
                  <>
                    <SiteTargetPicker
                      conversationId={action.source.conversationId}
                      value={selectedSite}
                      onChange={setSelectedSite}
                      disabled={mutation.isPending}
                    />
                    {selectedSite && (
                      <FieldShell
                        id={`${id}-existing-url`}
                        label={t("webSites.url")}
                      >
                        <Input
                          id={`${id}-existing-url`}
                          readOnly
                          value={
                            selectedSite.url ??
                            new URL(selectedSite.url_path, window.location.origin)
                              .href
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          {t(
                            selectedSite.status === "disabled"
                              ? "webSites.updateDisabledDescription"
                              : "webSites.updateDescription"
                          )}
                        </p>
                      </FieldShell>
                    )}
                  </>
                )}
                {(action.kind === "edit" ||
                  (action.kind === "share" && publishMode === "new")) && (
                  <>
                    <FieldShell
                      id={`${id}-name`}
                      label={t("webSites.name")}
                      required
                    >
                      <Input
                        id={`${id}-name`}
                        aria-required="true"
                        value={name}
                        maxLength={240}
                        disabled={mutation.isPending}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </FieldShell>
                    <FieldShell
                      id={`${id}-description`}
                      label={t("webSites.summary")}
                    >
                      <Textarea
                        id={`${id}-description`}
                        className="min-h-16 resize-y"
                        rows={2}
                        value={description}
                        maxLength={1000}
                        disabled={mutation.isPending}
                        onChange={(event) => setDescription(event.target.value)}
                      />
                    </FieldShell>
                    <FieldShell
                      id={`${id}-slug`}
                      label={t("webSites.slug")}
                      error={
                        slug && !webSiteSlugSchema.safeParse(slug).success
                          ? t("webSites.invalidSlug")
                          : undefined
                      }
                    >
                      <Input
                        id={`${id}-slug`}
                        aria-describedby={`${id}-slug-help${slug && !webSiteSlugSchema.safeParse(slug).success ? ` ${id}-slug-error` : ""}`}
                        aria-invalid={Boolean(
                          slug && !webSiteSlugSchema.safeParse(slug).success
                        )}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={slug}
                        maxLength={80}
                        placeholder={t(
                          action.kind === "edit"
                            ? "webSites.slugPlaceholderEdit"
                            : "webSites.slugPlaceholder"
                        )}
                        disabled={mutation.isPending}
                        onChange={(event) => setSlug(event.target.value)}
                      />
                      <p
                        id={`${id}-slug-help`}
                        className="text-xs leading-relaxed text-muted-foreground"
                      >
                        {t("webSites.slugHelp")}
                      </p>
                    </FieldShell>
                    {action.kind === "edit" && (
                      <FieldShell
                        id={`${id}-passcode`}
                        label={t("webSites.passcode")}
                        error={
                          passcode &&
                          !webSitePasscodeSchema.safeParse(passcode).success
                            ? t("webSites.invalidPasscode")
                            : undefined
                        }
                      >
                        <PasswordInput
                          id={`${id}-passcode`}
                          fieldLabel={t("webSites.passcode")}
                          autoComplete="new-password"
                          aria-describedby={`${id}-passcode-help`}
                          aria-invalid={Boolean(
                            passcode &&
                            !webSitePasscodeSchema.safeParse(passcode).success
                          )}
                          value={passcode}
                          maxLength={128}
                          placeholder={t("webSites.passcodePlaceholder")}
                          disabled={mutation.isPending || removePasscode}
                          onChange={(event) => {
                            setPasscode(event.target.value)
                            setRemovePasscode(false)
                          }}
                        />
                        <p
                          id={`${id}-passcode-help`}
                          className="text-xs leading-relaxed text-muted-foreground"
                        >
                          {t("webSites.passcodeHelp")}
                        </p>
                        {action.site.passcode_protected && !passcode && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="mt-0.5 w-fit self-start justify-self-start rounded-full border-border/70 bg-transparent px-2.5 text-muted-foreground hover:border-border hover:bg-muted/50 hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground max-sm:min-h-11"
                            aria-pressed={removePasscode}
                            disabled={mutation.isPending}
                            onClick={() => setRemovePasscode((value) => !value)}
                          >
                            {removePasscode ? (
                              <LockIcon
                                className="size-3"
                                data-icon="inline-start"
                                aria-hidden="true"
                              />
                            ) : (
                              <LockOpenIcon
                                className="size-3"
                                data-icon="inline-start"
                                aria-hidden="true"
                              />
                            )}
                            {t(
                              removePasscode
                                ? "webSites.passcodeKeep"
                                : "webSites.passcodeRemove"
                            )}
                          </Button>
                        )}
                      </FieldShell>
                    )}
                    {action.kind === "edit" && (
                      <FieldShell
                        id={`${id}-analytics`}
                        label={t("webSites.analytics")}
                      >
                        <div className="flex items-center justify-between gap-4">
                          <p
                            id={`${id}-analytics-help`}
                            className="min-w-0 text-xs leading-relaxed text-muted-foreground"
                          >
                            {t(
                              analyticsLocked
                                ? "webSites.analyticsDisabledHelp"
                                : "webSites.analyticsHelp"
                            )}
                          </p>
                          <Switch
                            id={`${id}-analytics`}
                            checked={analytics}
                            disabled={mutation.isPending || analyticsLocked}
                            aria-describedby={`${id}-analytics-help`}
                            onCheckedChange={setAnalytics}
                          />
                        </div>
                      </FieldShell>
                    )}
                  </>
                )}
                {action.kind === "publish" && (
                  <FieldShell
                    id={`${id}-source`}
                    label={t("webSites.sourceFile")}
                    required
                  >
                    {sources.isPending ? (
                      <Spinner />
                    ) : sources.error ? (
                      <StatusBanner variant="error">
                        {getErrorMessage(sources.error, t)}
                      </StatusBanner>
                    ) : (
                      <Select
                        value={fileId || null}
                        onValueChange={(value) => value && setFileId(value)}
                        items={sourceItems}
                      >
                        <SelectTrigger
                          id={`${id}-source`}
                          className="w-full"
                          aria-required="true"
                        >
                          <SelectValue
                            placeholder={t("webSites.selectSource")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {sourceItems.map((file) => (
                              <SelectItem key={file.value} value={file.value}>
                                {file.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                    {!sources.isPending &&
                      !sources.error &&
                      !sources.data?.length && (
                        <p className="text-sm text-muted-foreground">
                          {t("webSites.noSources")}
                        </p>
                      )}
                  </FieldShell>
                )}
                {action.kind === "delete" && (
                  <div className="flex min-w-0 items-center gap-3 rounded-lg bg-muted/50 px-3 py-3">
                    <GlobeIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <p className="min-w-0 text-sm leading-5 font-medium [overflow-wrap:anywhere]">
                      {action.site.name}
                    </p>
                  </div>
                )}
              </FieldGroup>
            )}
          </div>
        </form>
        <DialogFooter className="flex-row justify-end gap-2 px-6 pb-6 sm:justify-end">
          <Button
            type="button"
            variant="ghost"
            className={action.kind === "delete" ? "h-8 px-4" : undefined}
            disabled={mutation.isPending}
            onClick={() => onClose()}
          >
            {t(visibleResult ? "webSites.done" : "webSites.cancel")}
          </Button>
          {visibleResult ? (
            <Button type="button" onClick={() => void copy()}>
              <CopyIcon aria-hidden="true" />
              {t("webSites.copy")}
            </Button>
          ) : !lookupPending && !lookupError ? (
            <Button
              type="submit"
              form={formId}
              className={action.kind === "delete" ? "h-8 px-4" : undefined}
              disabled={!valid || mutation.isPending}
              variant={action.kind === "delete" ? "destructive" : "default"}
            >
              {mutation.isPending && <Spinner />}
              {!mutation.isPending && action.kind === "share" && !updating && (
                <Link2Icon aria-hidden="true" />
              )}
              {!mutation.isPending && updating && (
                <UploadIcon aria-hidden="true" />
              )}
              {t(
                action.kind === "delete"
                  ? "webSites.delete"
                  : action.kind === "edit"
                    ? "webSites.save"
                    : updating
                      ? "webSites.updateSite"
                      : "webSites.publish"
              )}
            </Button>
          ) : null}
        </DialogFooter>
        <DialogClose
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-3 right-3 text-muted-foreground"
            />
          }
          disabled={mutation.isPending}
          aria-label={t("common.close")}
        >
          <XIcon aria-hidden="true" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}

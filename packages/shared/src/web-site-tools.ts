import { z } from "zod";

import { errorCodeSchema } from "./errors.js";
import {
  webSiteBackendConfigureSchema,
  webSiteBackendInspectSchema,
  webSiteBackendPrepareSchema,
  webSiteBackendSchema,
} from "./web-site-backends.js";
import {
  webSiteCreateSchema,
  webSiteMetadataFields,
  webSitePageSchema,
  webSitePublishSchema,
  webSiteSchema,
  webSiteSlugSchema,
  webSiteSourcesSchema,
  webSiteStatusSchema,
  type WebSiteLegacyToolRequest,
} from "./web-sites.js";

export const WEB_SITE_TOOL_BODY_LIMIT = 8_192;
export const WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS = 180_000;
const siteIdFields = { site_id: z.uuid() };
const siteAccessChangeSchema = z.union([
  z.strictObject({ status: z.literal("published") }),
  z.strictObject({ passcode: z.null() }),
]);
export type WebSiteAccessChange = z.infer<typeof siteAccessChangeSchema>;
const siteSettingsSchema = z.strictObject({
  ...webSiteMetadataFields,
  status: z.literal("disabled").optional(),
  analytics: z.boolean().optional(),
}).refine(value => Object.keys(value).length > 0 && !(value.status === "disabled" && value.analytics === true));

export const webSiteToolInputs = {
  list_sites: z.strictObject({
    search: z.string().trim().max(240).optional(),
    status: webSiteStatusSchema.optional(),
    cursor: z.string().max(100).optional(),
    limit: z.number().int().min(1).max(100).default(30),
  }),
  publish_site: z.strictObject({
    site: webSiteCreateSchema.omit({ conversation_id: true, passcode: true }).optional(),
  }),
  update_site: z.strictObject({
    ...siteIdFields,
    changes: z.union([webSitePublishSchema, siteSettingsSchema, siteAccessChangeSchema]),
  }),
  unpublish_site: z.strictObject(siteIdFields),
  delete_site: z.strictObject(siteIdFields),
  prepare_web_site_backend: webSiteBackendPrepareSchema,
  configure_web_site_backend: webSiteBackendConfigureSchema,
  inspect_web_site_backend: webSiteBackendInspectSchema,
};
export const webSitePublicationMutationToolNames = ["publish_site", "update_site", "unpublish_site", "delete_site"] as const;

export const webSiteToolRequestSchema = z.discriminatedUnion("tool", [
  webSiteToolInputs.list_sites.extend({ tool: z.literal("list_sites") }),
  webSiteToolInputs.publish_site.extend({ tool: z.literal("publish_site") }),
  webSiteToolInputs.update_site.extend({ tool: z.literal("update_site") }),
  webSiteToolInputs.unpublish_site.extend({ tool: z.literal("unpublish_site") }),
  webSiteToolInputs.delete_site.extend({ tool: z.literal("delete_site") }),
  webSiteToolInputs.prepare_web_site_backend.extend({ tool: z.literal("prepare_web_site_backend") }),
  webSiteToolInputs.configure_web_site_backend.extend({ tool: z.literal("configure_web_site_backend") }),
  webSiteToolInputs.inspect_web_site_backend.extend({ tool: z.literal("inspect_web_site_backend") }),
]);
export type WebSiteToolRequest = z.infer<typeof webSiteToolRequestSchema>;

export function isWebSiteAccessChange(changes: z.infer<typeof webSiteToolInputs.update_site>["changes"]): changes is WebSiteAccessChange {
  return "passcode" in changes || ("status" in changes && changes.status === "published");
}

export function isAllowedLegacyWebSiteToolRequest(request: WebSiteLegacyToolRequest): boolean {
  // Publication and deletion require the decision form on the scoped relay.
  return request.operation !== "publish" && request.operation !== "delete" &&
    (request.operation !== "update" || (request.status !== "published" && request.passcode === undefined));
}

export const linkedSiteSchema = webSiteSchema.omit({ url_path: true }).extend({
  url: z.url({ protocol: /^https?$/u }),
});
export type LinkedWebSite = z.infer<typeof linkedSiteSchema>;
const siteChangeResultSchema = z.strictObject({
  tool: z.enum(["update_site", "unpublish_site"]),
  site: linkedSiteSchema,
});
export const webSiteToolResultSchema = z.union([
  webSitePageSchema.extend({
    tool: z.literal("list_sites"),
    items: z.array(linkedSiteSchema),
  }),
  z.strictObject({
    tool: z.literal("publish_site"),
    outcome: z.enum(["published", "existing"]),
    site: linkedSiteSchema,
  }),
  z.strictObject({
    tool: z.literal("publish_site"),
    outcome: z.literal("sources"),
    sources: webSiteSourcesSchema,
  }),
  siteChangeResultSchema,
  z.strictObject({ tool: z.literal("delete_site"), ...siteIdFields }),
  z.strictObject({
    tool: z.enum(["prepare_web_site_backend", "inspect_web_site_backend"]),
    backend: webSiteBackendSchema,
  }),
  z.strictObject({ tool: z.literal("configure_web_site_backend"), resource: z.record(z.string(), z.unknown()) }),
  z.strictObject({
    tool: z.enum(["publish_site", "update_site", "delete_site"]),
    outcome: z.literal("cancelled"),
  }),
]);
export type WebSiteToolResult = z.infer<typeof webSiteToolResultSchema>;

export const webSiteToolFailureSchema = z.strictObject({
  code: errorCodeSchema,
  retryable: z.boolean(),
});
export type WebSiteToolFailure = z.infer<typeof webSiteToolFailureSchema>;

export const webSiteTargetSchema = webSiteSchema.pick({
  name: true,
  slug: true,
  status: true,
  release_id: true,
});
export const webSiteAccessTargetSchema = webSiteTargetSchema.extend({ updated_at: z.iso.datetime() });
export type WebSiteTarget = z.infer<typeof webSiteTargetSchema> | z.infer<typeof webSiteAccessTargetSchema>;

// These payloads stay between the API and the authenticated Runner.
const siteConfirmationSchema = z.union([
  z.strictObject({
    tool: z.literal("publish_site"),
    site: webSiteCreateSchema.extend({ slug: webSiteSlugSchema }),
  }),
  z.strictObject({
    tool: z.literal("update_site"),
    ...siteIdFields,
    file_id: z.uuid(),
    backend_id: z.uuid().optional(),
    expected: webSiteTargetSchema.extend({ status: z.literal("published") }),
  }),
  z.strictObject({
    tool: z.literal("update_site"),
    ...siteIdFields,
    changes: siteAccessChangeSchema,
    expected: webSiteAccessTargetSchema,
  }),
  z.strictObject({
    tool: z.literal("delete_site"),
    ...siteIdFields,
    expected: webSiteTargetSchema,
  }),
]);
export type WebSiteToolConfirmation = z.infer<typeof siteConfirmationSchema>;

const toolTurnFields = { conversationId: z.uuid(), turnId: z.uuid() };
export const internalWebSiteToolRequestSchema = z.strictObject({
  ...toolTurnFields,
  request: webSiteToolRequestSchema,
  // Older APIs reject this field before they can execute an unconfirmed deletion.
  requiresDeleteApproval: z.literal(true).optional(),
  // Older APIs accept a replacement's backend_id but drop it before creating a release.
  requiresBackendBinding: z.literal(true).optional(),
}).refine(({ request, requiresDeleteApproval, requiresBackendBinding }) =>
  (request.tool !== "delete_site" || requiresDeleteApproval === true) &&
  (request.tool !== "update_site" || !("backend_id" in request.changes) || !request.changes.backend_id || requiresBackendBinding === true),
);
export type InternalWebSiteToolRequest = z.infer<typeof internalWebSiteToolRequestSchema>;
export const internalWebSiteToolConfirmSchema = z.strictObject({
  ...toolTurnFields,
  confirmation: siteConfirmationSchema,
});
export type InternalWebSiteToolConfirm = z.infer<typeof internalWebSiteToolConfirmSchema>;

export const webSiteToolApprovalSchema = z.strictObject({
  confirmation: siteConfirmationSchema,
  message: z.string().min(1).max(4_000),
  decisionLabel: z.string().min(1).max(160),
  approveLabel: z.string().min(1).max(500),
  rejectLabel: z.string().min(1).max(500),
});
export type WebSiteToolApproval = z.infer<typeof webSiteToolApprovalSchema>;
export const internalWebSiteToolResultSchema = z.union([webSiteToolApprovalSchema, webSiteToolResultSchema]);

import { internalAutomationMonitoringRoutes, internalAutomationRoutes } from "./modules/automations/internal-routes.js";
import { conversationBrowserRoutes } from "./modules/conversations/browser-routes.js";
import { internalWebSearchRoutes } from "./modules/system/web-search-internal-routes.js";
import { publicKnowledgeManagementRoutes, publicKnowledgeVisitorRoutes } from "./modules/public-knowledge/routes.js";
import { htmlPreviewRoutes, htmlPreviewResourceRoutes } from "./modules/html-preview/routes.js";
import { SamlSettingsService } from "./modules/saml/settings.js";
import { SamlProtocol } from "./modules/saml/protocol.js";
import { RedisSamlStateStore } from "./modules/saml/state.js";
import { samlRoutes } from "./modules/saml/routes.js";
import { applicationCenterRoutes, adminApplicationCenterRoutes } from "./modules/applications/center-routes.js";
import { applicationDevelopmentRoutes, internalApplicationBuilderRoutes } from "./modules/applications/development-routes.js";
import { registerRunnerRuntimeScope } from "./modules/events/runtime-scope.js";
import { registerBrowserUseRoutes } from "./modules/browser-use/routes.js";
import { registerDesktopDeviceRoutes } from "./modules/desktop-devices/routes.js";
import { DesktopDeviceService } from "./modules/desktop-devices/service.js";
import { PrismaDesktopDeviceRepository } from "./modules/desktop-devices/repository.js";
import { RedisDesktopDeviceCoordinator } from "./modules/desktop-devices/coordinator.js";
import { registerDesktopExecution } from "./modules/desktop-devices/execution.js";
import { desktopLocalModelRoutes } from "./modules/model-proxy/local-routes.js";
import { DesktopCloudToolGateway } from "./modules/desktop-devices/cloud-tools.js";
import { RedisDesktopCloudToolRelay } from "./modules/desktop-devices/cloud-tool-relay.js";
import { DesktopFileRootService, PrismaDesktopFileRootRepository } from "./modules/desktop-devices/file-roots.js";
import { desktopFileRootRoutes } from "./modules/desktop-devices/file-root-routes.js";
import { internalDesktopCloudToolRoutes } from "./modules/desktop-devices/cloud-tool-routes.js";
import {
  createDesktopComputerPauseAuditClient,
  recordDesktopComputerPauseAudit,
  type DesktopComputerControl,
} from "./modules/desktop-devices/computer-control.js";
import { DesktopComputerPauseAudit } from "./modules/desktop-devices/pause-audit.js";
import { DesktopBrowserUse } from "./modules/desktop-devices/browser-use.js";
import { isDesktopRunActive } from "./modules/desktop-credentials/run-authority.js";
import { DesktopRunLeases } from "./modules/desktop-credentials/run-leases.js";
import { localComputerRoutes } from "./modules/local-computer/routes.js";
import { LocalComputerService } from "./modules/local-computer/service.js";
import { DesktopLoginService, RedisDesktopLoginStore } from "./modules/auth/desktop-login.js";
import { BrowserUseService } from "./modules/browser-use/service.js";
import { BrowserUseIntentService } from "./modules/browser-use/intent.js";
import { RedisBrowserStore } from "./modules/browser-use/store.js";
import { finishTaskRequest, withTaskLatencyContext } from "./lib/task-latency.js";
import cookie from "@fastify/cookie";
import { socialAuthRoutes } from "./modules/social-auth/routes.js";
import { connectionRoutes, internalConnectionRoutes } from "./modules/connections/routes.js";
import { ConnectionService } from "./modules/connections/service.js";
import { PrismaConnectionRepository } from "./modules/connections/repository.js";
import { ProviderConnectionProtocol } from "./modules/connections/google-protocol.js";
import { WorkspaceConnections } from "./modules/connections/workspace-adapter.js";
import { MicrosoftFilesGraph } from "./modules/connections/graph.js";
import { SocialSettingsService } from "./modules/social-auth/settings.js";
import { ConnectionSettingsService } from "./modules/connections/settings.js";
import { connectionSettingsRoutes } from "./modules/connections/settings-routes.js";
import { PrismaSocialRepository } from "./modules/social-auth/repository.js";
import { RedisSocialStateStore } from "./modules/social-auth/state.js";
import { OpenIdSocialProtocol } from "./modules/social-auth/protocol.js";
import { SocialAuthService } from "./modules/social-auth/service.js";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import multipart from "@fastify/multipart";
import {
  DESKTOP_LOCAL_MODEL_PATH,
  FEEDBACK_MAX_TOTAL_IMAGE_SIZE_BYTES,
  initializeSystemResultSchema,
  knowledgeBaseCreationCapabilitySchema,
  knowledgeSearchCapabilitySchema,
  type MaintenanceStatus,
} from "@linksense/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { readRuntimeBuildId } from "./lib/build-info.js";
import { registerClientBuildGuard } from "./plugins/client-build.js";

import type { AppServices } from "./services.js";
import { createApiCorsOptions } from "./lib/cors.js";
import { resolveLocale } from "./lib/locale.js";
import { errorEnvelope, ok, requestPathname } from "./lib/http.js";
import { AppError, errorDetails, normalizeError } from "./lib/errors.js";
import {
  ApiLogController,
  createLoggerOptions,
  sanitizeRequestForLog,
} from "./lib/logger.js";
import { authenticationPlugin } from "./plugins/authentication.js";
import { systemRoutes, adminSystemRoutes } from "./modules/system/routes.js";
import { desktopInstanceRoutes } from "./modules/system/desktop-instance-routes.js";
import { sensitiveDataRoutes } from "./modules/sensitive-data/routes.js";
import { projectRoutes } from "./modules/projects/routes.js";
import { conversationRoutes } from "./modules/conversations/routes.js";
import { publicConversationShareRoutes } from "./modules/conversations/share-routes.js";
import { internalWebSiteRoutes, publicWebSiteRoutes, webSiteRoutes } from "./modules/web-sites/routes.js";
import { internalWebSiteToolRoutes } from "./modules/web-sites/internal-routes.js";
import { WebSiteToolService } from "./modules/web-sites/tool-service.js";
import { registerWebSiteBackendGateway } from "./modules/web-site-backends/gateway.js";
import { registerPublicAppGateway } from "./modules/web-site-backends/sandbox-gateway.js";
import { WebSiteVisitorSessions } from "./modules/web-site-backends/visitor-sessions.js";
import { fileRoutes } from "./modules/files/routes.js";
import { internalRunnerRoutes, sseRoutes } from "./modules/events/routes.js";
import { auditRoutes } from "./modules/audit/routes.js";
import { desktopActivityRoutes } from "./modules/audit/desktop-activity-routes.js";
import {
  AuthService,
  ConfigurableMicrosoftTeamsTokenVerifier,
  ConfigurableOpenIdClientFlow,
  PrismaAuthRepository,
  RedisOidcStateStore,
  authRoutes,
  projectAuthenticatedUser,
  type PasswordMailGateway,
} from "./modules/auth/index.js";
import { ACCESS_TOKEN_TTL_SECONDS } from "./config.js";
import { capabilityRoutes } from "./modules/capabilities/routes.js";
import { internalSkillCreatorRoutes } from "./modules/capabilities/internal-skill-creator-routes.js";
import { internalSkillManagementRoutes } from "./modules/capabilities/internal-skill-management-routes.js";
import { credentialRoutes } from "./modules/credentials/routes.js";
import { adminUserRoutes, meRoutes } from "./modules/users/routes.js";
import {
  adminFeedbackRoutes,
  feedbackRoutes,
} from "./modules/feedback/routes.js";
import { voiceTranscriptionRoutes } from "./modules/voice/routes.js";
import { siteIconRoutes } from "./modules/site-icons/routes.js";
import { externalImageRoutes } from "./modules/external-images/routes.js";
import { knowledgeRoutes } from "./modules/knowledge/routes.js";
import {
  createNotInstalledKnowledgeSearchCapability,
  KnowledgeSearchCapabilityReader,
} from "./modules/knowledge/search-capability.js";
import {
  createNotInstalledKnowledgeBaseCreationCapability,
  KnowledgeBaseCreationCapabilityReader,
} from "./modules/knowledge/creation-capability.js";
import { internalKnowledgeSearchRoutes } from "./modules/knowledge/internal-routes.js";
import { internalImageGenerationRoutes } from "./modules/system/image-generation-internal-routes.js";
import { internalCurrentUserRoutes } from "./modules/users/internal-routes.js";
import { knowledgeAdminRoutes } from "./modules/knowledge/admin-routes.js";
import { knowledgeMaintenanceRoutes } from "./modules/knowledge/maintenance-routes.js";
import { KnowledgeCitationReadService } from "./modules/knowledge/citation-read.js";
import { knowledgeCitationRoutes } from "./modules/knowledge/citation-routes.js";
import { knowledgeTurnAssetRoutes } from "./modules/knowledge/turn-asset-routes.js";
import {
  adminMarketplaceRoutes,
  marketplaceRoutes,
} from "./modules/marketplace/routes.js";
import {
  personalUsageRoutes,
  usageAnalyticsRoutes,
} from "./modules/usage/routes.js";
import {
  applicationRoutes,
  interactiveApplicationRuntimeRoutes,
} from "./modules/applications/index.js";
import { mcpServerRoutes } from "./modules/mcp/routes.js";
import { automationRoutes } from "./modules/automations/routes.js";
import { completionNotificationRoutes } from "./modules/completion-notifications/routes.js";
import { clawHubRoutes } from "./modules/clawhub/routes.js";
import { botChannelRoutes } from "./modules/bot-channels/routes.js";
import { feishuRoutes } from "./modules/feishu/routes.js";
import { weixinRoutes } from "./modules/weixin/routes.js";
import {
  applicationEmbedRoutes,
  applicationExternalManagementRoutes,
} from "./modules/application-embed/index.js";
import { LocalFilesystemObjectStorage } from "./adapters/object-storage.js";
import { registerLocalObjectStorageRoutes } from "./adapters/local-object-storage-routes.js";

export const SENSITIVE_REQUEST_LOG_PATHS = [
  'req.headers["x-appwrite-key"]',
  'req.headers["x-appwrite-session"]',
  'req.headers["x-appwrite-jwt"]',
  'req.headers["x-fallback-cookies"]',
  'req.headers["x-linksense-app-capability"]',
  'req.headers["x-linksense-file-name"]',
  'req.headers["x-linksense-desktop-attachment-grant"]',
  "req.headers.authorization",
  "req.headers.cookie",
  "req.body.passcode",
  "req.body.request.passcode",
  "req.body.password",
  "req.body.initialization_credential",
  "req.body.current_password",
  "req.body.new_password",
  "req.body.token",
  "req.body.secret_payload",
  "req.body.secret_fields[*].value",
  "req.body.credential",
  "req.body.decision_api_key",
  "req.body.context",
  "req.body.environment",
  "req.body.json",
  "req.body.client_secret",
  "req.body.secret",
  "req.body.signing_private_key",
  "req.body.SAMLResponse",
  "req.body.RelayState",
  "req.body.audio_data_url",
  "req.body.icon.data_base64",
  "req.body.request.input_images[*].data_base64",
  "req.body.request.mask.data_base64",
  "req.body.instruction",
  "req.body.verify_code",
  "req.body.app_secret",
  "req.body.ticket",
  "req.body.code",
  "req.body.code_verifier",
  "req.body.pairing.code",
  "req.body.session_id",
  "req.body.renewal_token",
  "req.body.values[*].value",
  "res.headers.set-cookie",
] as const;

export async function buildApi(
  services: AppServices,
): Promise<FastifyInstance> {
  const buildId = readRuntimeBuildId(services.config.nodeEnv);
  await services.system.prepare();
  const maximumMultipartFileSize = Math.max(
    services.config.upload.maxFileSizeBytes,
    services.config.knowledge.upload.maxFileSizeBytes,
    FEEDBACK_MAX_TOTAL_IMAGE_SIZE_BYTES,
  );
  const app = Fastify({
    trustProxy: services.config.trustProxy,
    logController: new ApiLogController(),
    logger: {
      ...createLoggerOptions(),
      serializers: { req: sanitizeRequestForLog },
      redact: {
        paths: [...SENSITIVE_REQUEST_LOG_PATHS],
        censor: "[REDACTED]",
      },
    },
    bodyLimit: maximumMultipartFileSize + 1024 * 1024,
  });

  registerPublicAppGateway(app, services.webSiteBackends, services.webSites,
    new WebSiteVisitorSessions(services.redis.client, services.config), services.config);
  const takeUnlockAttempt = (siteId: string, ip: string) => services.redis.takeWebSiteUnlockAttempt(siteId, ip);
  registerWebSiteBackendGateway(app, services.webSiteBackends, services.webSites, {
    accessSecret: services.config.jwtSecret, takeUnlockAttempt,
    ...(services.config.analytics ? { analyticsOrigin: new URL(services.config.analytics.baseUrl).origin } : {}),
  });
  app.addHook("onRequest", (request, _reply, done) => { withTaskLatencyContext(request.log, done, { requestId: request.id }); });
  app.addHook("onResponse", async () => { finishTaskRequest(); });
  await app.register(cors, createApiCorsOptions(services.config.publicBaseUrl));
  registerClientBuildGuard(app, buildId);
  await app.register(cookie);
  await app.register(jwt, {
    secret: services.config.jwtSecret,
    sign: { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
  });
  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: maximumMultipartFileSize,
    },
  });
  await app.register(authenticationPlugin, { prisma: services.prisma });
  const browserUseEndpoint = new URL("api/v1/local-browser", `${services.config.publicBaseUrl.replace(/\/$/, "")}/`);
  const authService = createAuthService(app, services);
  await authService.prepare();
  await services.jobs.start(authService, services.system);
  await services.passwordResetMail.start();

  registerRunnerRuntimeScope(app, services.prisma, services.config.runnerSharedSecret);
  registerResponseSecurityHeaders(app);

  app.setErrorHandler((error, request, reply) => {
    const normalized = normalizeError(error);
    const locale = resolveLocale(
      request,
      request.authUser?.preferredLocale,
      services.system.defaultLocale,
    );
    const details = errorDetails(normalized.code, locale);
    if (details.status >= 500) {
      request.log.error(
        {
          errorClass: error instanceof Error ? error.name : "unknown",
          errorCode: normalized.code,
        },
        "request failed",
      );
    }
    void reply
      .code(normalized.statusOverride ?? details.status)
      .send(
        errorEnvelope(
          normalized.code,
          details.messageKey,
          details.message,
          normalized.params,
          request.id,
        ),
      );
  });

  if (services.storage instanceof LocalFilesystemObjectStorage) {
    await registerLocalObjectStorageRoutes(app, services.storage);
  }

  registerMaintenanceGuard(app, services.system);

  await app.register(desktopInstanceRoutes, { services });
  await app.register(systemRoutes, { prefix: "/api/v1/system", services });
  await app.register(sensitiveDataRoutes, { service: services.sensitiveData });
  app.post("/api/v1/system/initialize", async (request, reply) => {
    const result = await authService.initialize(request.body, {
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"] ?? null,
    });
    return reply.code(201).send({
      success: true,
      data: initializeSystemResultSchema.parse({
        user: projectAuthenticatedUser(result.user),
      }),
      request_id: request.id,
    });
  });
  await app.register(authRoutes, {
    prefix: "/api/v1/auth",
    service: authService,
    desktopLogin: new DesktopLoginService(authService, new RedisDesktopLoginStore(services.redis)),
    secureCookies: services.config.publicUrlUsesHttps,
    publicBaseUrl: services.config.publicBaseUrl,
    authenticate: app.authenticate,
    getAuthenticatedUser: async (request) => {
      await app.authenticate(request);
      if (!request.authUser) throw new Error("authenticated user missing");
      const user = await authService.getCurrentUser(request.authUser.id);
      if (user.email !== request.authUser.email || user.role !== request.authUser.role ||
        user.authValidAfter.toISOString() !== request.authUser.authValidAfter.toISOString()) {
        throw new AppError("AUTH_SESSION_EXPIRED");
      }
      return user;
    },
  });
  const samlSettings = new SamlSettingsService(services.prisma, services.config);
  await app.register(samlRoutes, {
    settings: samlSettings,
    protocol: new SamlProtocol(samlSettings, new RedisSamlStateStore(services.redis)),
    auth: authService,
    publicBaseUrl: services.config.publicBaseUrl,
  });
  const socialSettings = new SocialSettingsService(services.prisma, services.config);
  const socialRepository = new PrismaSocialRepository(services.prisma, socialSettings);
  const connectionSettings = new ConnectionSettingsService(services.prisma, services.config);
  await app.register(connectionSettingsRoutes, { settings: connectionSettings });
  const connections = new ConnectionService({
    repository: new PrismaConnectionRepository(services.prisma),
    settings: connectionSettings,
    states: new RedisSocialStateStore(services.redis),
    workspace: new WorkspaceConnections(),
    protocol: new ProviderConnectionProtocol(services.config.publicBaseUrl),
    graph: new MicrosoftFilesGraph({
      allowBenchmarkProxyAddresses: services.config.safeHttp.allowBenchmarkProxyAddresses,
    }),
    audit: services.audit,
    masterKey: services.config.credentialMasterKey,
    keyId: services.config.credentialKeyId,
  });
  await app.register(connectionRoutes, {
    service: connections,
    publicBaseUrl: services.config.publicBaseUrl,
  });
  await app.register(internalConnectionRoutes, {
    prefix: "/internal",
    service: connections,
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(socialAuthRoutes, {
    settings: socialSettings, repository: socialRepository, auth: authService,
    publicBaseUrl: services.config.publicBaseUrl,
    service: new SocialAuthService({
      settings: socialSettings, repository: socialRepository,
      states: new RedisSocialStateStore(services.redis),
      protocol: new OpenIdSocialProtocol(socialSettings), mailer: services.mailer,
      publicBaseUrl: services.config.publicBaseUrl,
    }),
  });
  const userAuthentication = {
    authenticate: app.authenticate,
    requireAdmin: app.requireAdmin,
    getActor: async (request: import("fastify").FastifyRequest) => {
      await app.authenticate(request);
      if (!request.authUser) throw new AppError("AUTH_REQUIRED");
      return {
        id: request.authUser.id,
        role: request.authUser.role,
        status: request.authUser.status,
      };
    },
  };
  await app.register(meRoutes, {
    prefix: "/api/v1/me",
    service: services.users,
    modelProviderSettings: services.modelProviderSettings,
    privacyMaskingSettings: services.privacyMaskingSettings,
    privacyMaskingActivity: services.privacyMaskingActivity,
    runner: services.runner,
    authentication: userAuthentication,
  });
  await app.register(personalUsageRoutes, {
    prefix: "/api/v1/me/usage",
    services,
  });
  await app.register(feedbackRoutes, {
    prefix: "/api/v1/feedback",
    services,
  });
  await app.register(adminFeedbackRoutes, {
    prefix: "/api/v1/admin/feedback",
    services,
  });
  await app.register(adminUserRoutes, {
    prefix: "/api/v1/admin",
    service: services.users,
    authentication: userAuthentication,
  });
  await app.register(
    async (capabilityApp) => {
      capabilityApp.addHook("preHandler", app.authenticate);
      await capabilityApp.register(capabilityRoutes, {
        service: services.capabilities,
      });
    },
    { prefix: "/api/v1/capabilities" },
  );
  await app.register(
    async (clawHubApp) => {
      clawHubApp.addHook("preHandler", app.authenticate);
      await clawHubApp.register(clawHubRoutes, {
        service: services.clawHub,
      });
    },
    { prefix: "/api/v1/clawhub" },
  );
  await app.register(
    async (marketplaceApp) => {
      marketplaceApp.addHook("preHandler", app.authenticate);
      await marketplaceApp.register(marketplaceRoutes, {
        service: services.marketplace,
      });
    },
    { prefix: "/api/v1/marketplace" },
  );
  await app.register(
    async (marketplaceAdminApp) => {
      marketplaceAdminApp.addHook("preHandler", app.requireAdmin);
      await marketplaceAdminApp.register(adminMarketplaceRoutes, {
        service: services.marketplace,
      });
    },
    { prefix: "/api/v1/admin/marketplace" },
  );
  await app.register(
    async (applicationApp) => {
      applicationApp.addHook("preHandler", app.authenticate);
      await applicationApp.register(applicationRoutes, {
        service: services.applications,
        usageAnalytics: services.usageAnalytics,
        createConversation: (ownerId, application) =>
          services.conversations.createApplicationConversation(
            ownerId,
            application,
          ),
      });
      await applicationApp.register(applicationExternalManagementRoutes, {
        service: services.applicationExternalAccess,
      });
      if (services.publicKnowledge) await applicationApp.register(publicKnowledgeManagementRoutes, { service: services.publicKnowledge });
    },
    { prefix: "/api/v1/applications" },
  );
  await app.register(async centerApp => {
    centerApp.addHook("preHandler", app.authenticate);
    await centerApp.register(applicationCenterRoutes, { service: services.applicationCenter });
  }, { prefix: "/api/v1/application-center" });
  await app.register(async centerApp => {
    centerApp.addHook("preHandler", app.requireAdmin);
    await centerApp.register(adminApplicationCenterRoutes, { service: services.applicationCenter });
  }, { prefix: "/api/v1/admin/application-center" });
  await app.register(interactiveApplicationRuntimeRoutes, {
    prefix: "/api/v1/interactive-app-runtime",
    service: services.applications,
  });
  await app.register(
    async (credentialApp) => {
      credentialApp.addHook("preHandler", app.authenticate);
      await credentialApp.register(credentialRoutes, {
        service: services.credentials,
      });
    },
    { prefix: "/api/v1/credentials" },
  );
  await app.register(
    async (mcpApp) => {
      mcpApp.addHook("preHandler", app.authenticate);
      await mcpApp.register(mcpServerRoutes, {
        service: services.mcpServers,
      });
    },
    { prefix: "/api/v1/mcp-servers" },
  );
  const fullKnowledgeServices =
    services.knowledge &&
    services.knowledgeSources &&
    services.knowledgeRuntime &&
    services.knowledgeGovernance
      ? {
          knowledge: services.knowledge,
          sources: services.knowledgeSources,
          runtime: services.knowledgeRuntime,
          governance: services.knowledgeGovernance,
        }
      : null;
  if (fullKnowledgeServices) {
    const knowledgeSearchCapability = new KnowledgeSearchCapabilityReader(() =>
      fullKnowledgeServices.runtime.health.check(),
    );
    const knowledgeBaseCreationCapability =
      new KnowledgeBaseCreationCapabilityReader(
        fullKnowledgeServices.runtime.health,
      );
    await app.register(
      async (knowledgeApp) => {
        knowledgeApp.addHook("preHandler", app.authenticate);
        await knowledgeApp.register(knowledgeRoutes, {
          service: fullKnowledgeServices.knowledge,
          sourceService: fullKnowledgeServices.sources,
          getSearchCapability: () => knowledgeSearchCapability.read(),
          creationCapability: knowledgeBaseCreationCapability,
          publicBaseUrl: services.config.publicBaseUrl,
        });
      },
      { prefix: "/api/v1/knowledge-bases" },
    );
    await app.register(
      async (knowledgeCitationApp) => {
        knowledgeCitationApp.addHook("preHandler", app.authenticate);
        await knowledgeCitationApp.register(knowledgeCitationRoutes, {
          service: new KnowledgeCitationReadService(
            services.prisma,
            fullKnowledgeServices.knowledge,
            fullKnowledgeServices.runtime.elasticsearch,
          ),
          publicBaseUrl: services.config.publicBaseUrl,
        });
      },
      { prefix: "/api/v1/knowledge-citations" },
    );
    await app.register(
      async (knowledgeAdminApp) => {
        knowledgeAdminApp.addHook("preHandler", app.requireAdmin);
        await knowledgeAdminApp.register(knowledgeAdminRoutes, {
          service: fullKnowledgeServices.governance.adminService,
        });
      },
      { prefix: "/api/v1/admin/knowledge-bases" },
    );
    await app.register(
      async (knowledgeMaintenanceApp) => {
        knowledgeMaintenanceApp.addHook("preHandler", app.requireAdmin);
        await knowledgeMaintenanceApp.register(knowledgeMaintenanceRoutes, {
          service: fullKnowledgeServices.governance.maintenanceService,
        });
      },
      { prefix: "/api/v1/admin/knowledge-maintenance" },
    );
  } else {
    await app.register(
      async (knowledgeCapabilityApp) => {
        knowledgeCapabilityApp.addHook("preHandler", app.authenticate);
        knowledgeCapabilityApp.get(
          "/search-capability",
          async (request, reply) =>
            reply.send(
              ok(
                knowledgeSearchCapabilitySchema.parse(
                  createNotInstalledKnowledgeSearchCapability(),
                ),
                request.id,
              ),
            ),
        );
        knowledgeCapabilityApp.get(
          "/creation-capability",
          async (request, reply) =>
            reply.send(
              ok(
                knowledgeBaseCreationCapabilitySchema.parse(
                  createNotInstalledKnowledgeBaseCreationCapability(),
                ),
                request.id,
              ),
            ),
        );
      },
      { prefix: "/api/v1/knowledge-bases" },
    );
  }
  await app.register(projectRoutes, {
    prefix: "/api/v1/projects",
    service: services.projects,
  });
  await app.register(conversationRoutes, {
    prefix: "/api/v1/conversations",
    services,
  });
  await app.register(publicConversationShareRoutes, {
    prefix: "/api/v1/shared-conversations",
    service: services.conversationShares,
  });
  await app.register(conversationBrowserRoutes, { prefix: "/api/v1/conversations", services });
  await app.register(htmlPreviewRoutes, {
    prefix: "/api/v1/conversations",
    service: services.htmlPreviews,
    conversations: services.conversations,
  });
  await app.register(htmlPreviewResourceRoutes, { prefix: "/html-preview", service: services.htmlPreviews });
  await app.register(webSiteRoutes, { prefix: "/api/v1/web-sites", service: services.webSites, publicBaseUrl: services.config.publicBaseUrl });
  await app.register(publicWebSiteRoutes, { prefix: "/web", service: services.webSites, publicBaseUrl: services.config.publicBaseUrl, accessSecret: services.config.jwtSecret, takeUnlockAttempt,
    ...(services.config.analytics ? { analyticsBaseUrl: services.config.analytics.baseUrl } : {}) });
  await app.register(internalWebSiteRoutes, { prefix: "/internal/web-sites", service: services.webSites, sharedSecret: services.config.runnerSharedSecret, publicBaseUrl: services.config.publicBaseUrl });
  await app.register(automationRoutes, {
    prefix: "/api/v1/automations",
    services,
  });
  await app.register(completionNotificationRoutes, {
    prefix: "/api/v1/completion-notifications",
    service: services.completionNotifications,
  });
  await app.register(weixinRoutes, {
    prefix: "/api/v1/weixin",
    service: services.weixin,
  });
  await app.register(botChannelRoutes, {
    prefix: "/api/v1/bot-channels",
    service: services.botChannels,
    runtime: services.botChannelRuntime,
  });
  await app.register(feishuRoutes, {
    prefix: "/api/v1/feishu",
    service: services.feishu,
  });
  if (services.knowledgeTurnAssets) {
    const knowledgeTurnAssets = services.knowledgeTurnAssets;
    await app.register(
      async (knowledgeTurnAssetApp) => {
        knowledgeTurnAssetApp.addHook("preHandler", app.authenticate);
        await knowledgeTurnAssetApp.register(knowledgeTurnAssetRoutes, {
          service: knowledgeTurnAssets,
        });
      },
      { prefix: "/api/v1/conversations" },
    );
  }
  await app.register(fileRoutes, {
    prefix: "/api/v1/conversations",
    services,
  });
  await app.register(sseRoutes, {
    prefix: "/api/v1/conversations",
    services,
  });
  await app.register(applicationEmbedRoutes, {
    prefix: "/api/v1/embed",
    services,
    developmentAssets: services.config.nodeEnv !== "production",
  });
  if (services.publicKnowledge) await app.register(publicKnowledgeVisitorRoutes, {
    prefix: "/api/v1/public-knowledge", service: services.publicKnowledge, developmentAssets: services.config.nodeEnv !== "production",
  });
  await app.register(siteIconRoutes, { prefix: "/api/v1", services });
  await app.register(externalImageRoutes, { prefix: "/api/v1", services });
  await app.register(internalRunnerRoutes, { prefix: "/internal", services });
  await app.register(internalWebSiteToolRoutes, {
    prefix: "/internal/web-sites",
    service: new WebSiteToolService(services.prisma, services.webSites, services.config.publicBaseUrl),
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(internalConversationReferenceRoutes, { prefix: "/internal", prisma: services.prisma, sharedSecret: services.config.runnerSharedSecret });
  await app.register(internalAutomationMonitoringRoutes, { prefix: "/internal", prisma: services.prisma, sharedSecret: services.config.runnerSharedSecret });
  await app.register(internalSkillCreatorRoutes, {
    prefix: "/internal/skill-creator",
    service: services.skillCreator,
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(internalSkillManagementRoutes, {
    prefix: "/internal/skills",
    service: services.skillManagement,
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(applicationDevelopmentRoutes, { prefix: "/api/v1/application-developments", service: services.applicationDevelopment });
  await app.register(internalApplicationBuilderRoutes, { prefix: "/internal/application-builder", service: services.applicationDevelopment, sharedSecret: services.config.runnerSharedSecret });
  if (services.knowledgeSearch) {
    await app.register(internalKnowledgeSearchRoutes, {
      prefix: "/internal",
      service: services.knowledgeSearch,
      sharedSecret: services.config.runnerSharedSecret,
    });
  }
  await app.register(internalWebSearchRoutes, {
    prefix: "/internal", service: services.webSearchSettings, sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(internalImageGenerationRoutes, {
    prefix: "/internal",
    service: services.imageGenerationSettings,
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(internalCurrentUserRoutes, {
    prefix: "/internal",
    service: services.users,
    sharedSecret: services.config.runnerSharedSecret,
  });
  const desktopCoordinator = new RedisDesktopDeviceCoordinator(services.redis.client);
  const desktopLeases = new DesktopRunLeases(services.redis.client, (scope, phase) =>
    isDesktopRunActive(services.prisma, desktopCoordinator, scope, phase));
  const browserStore = new RedisBrowserStore(services.redis.client);
  const { config } = services;
  const { credentialMasterKey, credentialKeyId } = config;
  const browser = new BrowserUseService(browserStore, browserUseEndpoint.href,
    config.desktopBrowserUseEnabled ? {
      credentialMasterKey, credentialKeyId, isActiveRun: scope => desktopLeases.isActiveToolScope(scope),
    } : undefined);
  await registerBrowserUseRoutes(app, {
    redis: services.redis.client,
    rateLimitHmacSecret: services.config.loginRateLimitHmacSecret,
    service: browser,
    webSites: services.webSites,
    prisma: services.prisma,
    sharedSecret: services.config.runnerSharedSecret,
    socketPath: `${browserUseEndpoint.pathname}/socket`,
    intent: new BrowserUseIntentService(services.prisma, browserStore, services.modelProviderSettings, services.usageAnalytics),
  });
  await app.register(desktopLocalModelRoutes, {
    prefix: DESKTOP_LOCAL_MODEL_PATH,
    auth: authService,
    defaultLocale: services.system.defaultLocale,
    settings: services.modelProviderSettings,
    creditLimits: services.creditLimits,
    privacyMasking: services.privacyMaskingSettings,
    sensitiveData: services.sensitiveData.settings,
    usage: services.usageAnalytics,
    redis: services.redis.client,
    rateLimitSecret: services.config.loginRateLimitHmacSecret,
  });
  let desktopComputerControl: DesktopComputerControl | undefined;
  const desktopExecution = await registerDesktopExecution(app, {
    ...services, connections,
    ...(config.desktopBrowserUseEnabled ? {
      browserUse: new DesktopBrowserUse(
        services.prisma, browser, browserStore, { credentialMasterKey, credentialKeyId }, services.webSites,
      ),
    } : {}),
  }, desktopCoordinator, desktopLeases, {
    onComputerControl: control => { desktopComputerControl = control; },
  });
  if (desktopExecution) await app.register(localComputerRoutes, {
    prefix: "/api/v1/conversations",
    service: new LocalComputerService(services.prisma),
  });
  // The Mac product control owns one lazy, dedicated audit connection; the
  // supervisor closes it only after all admitted writes have settled.
  let pauseAuditDb: ReturnType<typeof createDesktopComputerPauseAuditClient> | undefined;
  const pauseAudit = desktopComputerControl ? new DesktopComputerPauseAudit({
    write: receipt => {
      pauseAuditDb ??= createDesktopComputerPauseAuditClient(config.databaseUrl);
      return recordDesktopComputerPauseAudit(pauseAuditDb, receipt);
    },
    close: async () => {
      const current = pauseAuditDb;
      pauseAuditDb = undefined;
      await current?.$disconnect();
    },
    warn: message => app.log.warn(message),
  }) : undefined;
  const desktopFileRoots = new DesktopFileRootService(
    new PrismaDesktopFileRootRepository(services.prisma),
    services.audit,
  );
  await app.register(desktopFileRootRoutes, {
    prefix: "/api/v1/desktop/file-roots",
    service: desktopFileRoots,
  });
  const desktopCloudTools = new DesktopCloudToolGateway();
  await desktopCloudTools.start(
    new RedisDesktopCloudToolRelay(services.redis.client),
    { warn: (meta, message) => app.log.warn(meta, message) },
  );
  await registerDesktopDeviceRoutes(app, {
    service: new DesktopDeviceService(
      new PrismaDesktopDeviceRepository(services.prisma),
      desktopCoordinator,
    ),
    redis: services.redis.client,
    rateLimitHmacSecret: services.config.loginRateLimitHmacSecret,
    cloudTools: desktopCloudTools,
    ...(desktopExecution ? {
      execution: desktopExecution,
      knowledgeTools: services.knowledgeSearch !== null,
      connectionTools: true,
      browserTools: config.desktopBrowserUseEnabled,
      nativeApprovals: config.desktopNativeApprovalsEnabled,
      artifactTools: config.desktopArtifactsEnabled,
      websiteArtifacts: config.desktopWebsiteArtifactsEnabled,
      computerExecute: desktopComputerControl !== undefined,
      ...(desktopComputerControl && pauseAudit ? {
        computerControl: desktopComputerControl,
        pauseAudit,
      } : {}),
      onExecutionReady: (binding) => services.events.scheduleDesktopRecovery(binding),
    } : {}),
  });
  await app.register(internalDesktopCloudToolRoutes, {
    prefix: "/internal",
    prisma: services.prisma,
    sharedSecret: services.config.runnerSharedSecret,
    cloudTools: desktopCloudTools,
    browser,
    audit: services.audit,
  });
  app.addHook("preClose", async () => desktopCloudTools.close());
  await app.register(internalAutomationRoutes, {
    prefix: "/internal/automations",
    service: services.conversationAutomations,
    sharedSecret: services.config.runnerSharedSecret,
  });
  await app.register(auditRoutes, { prefix: "/api/v1/admin/audit", services });
  await app.register(desktopActivityRoutes, {
    prefix: "/api/v1/desktop",
    prisma: services.prisma,
  });
  await app.register(usageAnalyticsRoutes, {
    prefix: "/api/v1/admin/usage",
    services,
  });
  await app.register(voiceTranscriptionRoutes, {
    prefix: "/api/v1/voice",
    service: services.voiceTranscription,
    availability: services.voiceTranscriptionSettings,
    rateLimits: services.voiceTranscriptionRateLimits,
    creditLimits: services.creditLimits,
    defaultLocale: services.system.defaultLocale,
  });
  await app.register(adminSystemRoutes, { prefix: "/api/v1/admin", services });

  return app;
}

export function registerMaintenanceGuard(
  app: FastifyInstance,
  system: { getMaintenanceStatus(): Promise<MaintenanceStatus> },
): void {
  app.addHook("preHandler", async (request) => {
    if (request.method === "OPTIONS" || isMaintenanceExemptPath(request.url)) return;
    const maintenance = await system.getMaintenanceStatus();
    if (!maintenance.active) return;
    // Embedded visitors never inherit the application owner's admin exemption.
    const path = requestPathname(request.url);
    if (path.startsWith("/api/v1/embed/") || path.startsWith("/api/v1/public-knowledge/")) {
      throw new AppError("SYSTEM_MAINTENANCE_ACTIVE");
    }
    await app.authenticate(request);
    if (shouldBlockForMaintenance(maintenance, request.authUser?.role)) {
      throw new AppError("SYSTEM_MAINTENANCE_ACTIVE");
    }
  });
}

export function isMaintenanceExemptPath(url: string): boolean {
  const path = requestPathname(url);
  return (
    !path.startsWith("/api/v1/") ||
    path.startsWith("/api/v1/system/") ||
    path.startsWith("/api/v1/auth/") ||
    isEmbeddedApplicationFrame(path) ||
    // Renewal preserves an existing session; it grants no business access.
    path === "/api/v1/embed/sessions/renew" ||
    path.startsWith("/api/v1/admin/") ||
    path === "/api/v1/me"
  );
}

export function shouldBlockForMaintenance(
  maintenance: MaintenanceStatus,
  role: "user" | "admin" | undefined,
): boolean {
  return maintenance.active && role !== "admin";
}

export function registerResponseSecurityHeaders(app: FastifyInstance): void {
  const defaultContentSecurityPolicy = createContentSecurityPolicy();
  app.addHook("onSend", async (request, reply, payload) => {
    reply
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer");
    if (!reply.hasHeader("permissions-policy")) {
      reply.header(
        "permissions-policy",
        "camera=(), microphone=(self), geolocation=()",
      );
    }
    if (!reply.hasHeader("x-frame-options") && !isEmbeddedApplicationFrame(requestPathname(request.url))) {
      reply.header("x-frame-options", "SAMEORIGIN");
    }
    if (!reply.hasHeader("content-security-policy")) {
      reply.header("content-security-policy", defaultContentSecurityPolicy);
    }
    return payload;
  });
}

function isEmbeddedApplicationFrame(path: string): boolean {
  return path.startsWith("/api/v1/embed/frame/") || path.startsWith("/api/v1/public-knowledge/frame/");
}

export function createContentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "frame-src 'self'",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "frame-ancestors 'self' https://teams.microsoft.com https://*.teams.microsoft.com",
  ].join("; ");
}

export { sanitizeRequestForLog };

function createAuthService(
  app: FastifyInstance,
  services: AppServices,
): AuthService {
  const repository = new PrismaAuthRepository(services.prisma);
  const oidc = new ConfigurableOpenIdClientFlow(
    services.authenticationSettings,
    new RedisOidcStateStore(services.redis),
    { securePublicUrl: services.config.publicUrlUsesHttps },
  );
  const teams = new ConfigurableMicrosoftTeamsTokenVerifier(
    services.authenticationSettings,
    services.config.publicBaseUrl,
    { securePublicUrl: services.config.publicUrlUsesHttps },
  );
  const mail: PasswordMailGateway = {
    status: async () => (await services.mailer.health()).status,
    sendPasswordReset: (message) =>
      services.passwordResetMail.enqueue({
        purpose: "password_reset",
        deliveryId: message.deliveryId,
        tokenHash: message.tokenHash,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    sendRegistration: (message) =>
      services.passwordResetMail.enqueue({
        purpose: "registration",
        deliveryId: message.deliveryId,
        tokenHash: message.tokenHash,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
  };
  return new AuthService({
    persistence: repository,
    rateLimiter: services.redis,
    accessTokens: {
      issue: async (payload) => ({
        token: await app.jwt.sign(payload),
        expiresAt: new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1_000),
      }),
    },
    mail,
    readProductName: async () =>
      (await services.system.getProductSettings()).organization_display_name,
    config: services.config,
    oidc,
    teams,
    audit: services.audit,
  });
}
import { internalConversationReferenceRoutes } from "./modules/conversations/reference-routes.js";

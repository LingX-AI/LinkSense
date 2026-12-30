import { randomUUID } from "node:crypto";
import { applicationVersionNumberSchema, interactiveApplicationManifestSchema } from "@linksense/shared";
import { Prisma, type Application, type Conversation, type PrismaClient } from "../generated/prisma/client.js";
import { ApplicationPublicationService } from "../modules/applications/publication-service.js";
import { interactiveApplicationBaseInstructions, interactiveApplicationRuntimeInstructions } from "../modules/applications/service.js";
import { installationMigration, pendingApplicationOwners, predatesInstallationMigration } from "./runtime-layout-readiness.js";

/** Offline, resumable upgrade of live legacy configurations. Existing distribution
 * pointers and admitted turn history are never advanced by this operation. */
export async function convertApplicationInstallations(input: {
  prisma: PrismaClient; capabilityRoot: string; apply: boolean;
}): Promise<{ owners: number; consumers: number; debug: number; applied: boolean }> {
  const { prisma } = input;
  if (await prisma.conversationTurn.count({ where: { status: "running" } }) || await prisma.conversationTurnStartIntent.count()) throw new Error("MIGRATION_ACTIVE_TASKS");
  const [migration] = await prisma.$queryRaw<unknown[]>(installationMigration);
  if (!migration) throw new Error("MIGRATION_SCHEMA_REQUIRED");
  const applications = await prisma.$queryRaw<Array<Pick<Application,
    "id" | "ownerId" | "developmentOnly" | "interactivePackageId" | "instructions" | "usageInstructions" |
    "name" | "description" | "iconPreset" | "iconObjectKey"
  >>>(Prisma.sql`
    SELECT a.id, a.owner_id AS "ownerId", a.development_only AS "developmentOnly",
      a.interactive_package_id AS "interactivePackageId", a.instructions, a.usage_instructions AS "usageInstructions",
      a.name, a.description, a.icon_preset AS "iconPreset", a.icon_object_key AS "iconObjectKey"
    ${pendingApplicationOwners}
    ORDER BY a.id
  `);
  const publications = new ApplicationPublicationService(prisma, input.capabilityRoot);
  let owners = 0, consumers = 0, debug = 0;
  for (const application of applications) {
    const [test] = application.developmentOnly ? await prisma.$queryRaw<Array<{ interactiveApplicationPackageId: string | null }>>(Prisma.sql`
      SELECT c.interactive_application_package_id AS "interactiveApplicationPackageId" FROM conversations c
      WHERE c.application_id = ${application.id}::uuid AND c.owner_id = ${application.ownerId}::uuid
        AND EXISTS (SELECT 1 FROM conversation_turns t WHERE t.conversation_id = c.id)
      ORDER BY c.updated_at DESC, c.id LIMIT 1
    `) : [];
    if (application.developmentOnly && !test) continue;
    if (application.developmentOnly) debug++; else owners++;
    if (!input.apply) continue;
    const latest = await prisma.applicationVersion.findFirst({ where: { applicationId: application.id }, orderBy: { versionNumber: "desc" } });
    const pending = await prisma.applicationVersion.findFirst({ where: { applicationId: application.id, assetsReady: false }, orderBy: { versionNumber: "desc" } });
    const packageId = test?.interactiveApplicationPackageId ?? application.interactivePackageId;
    const page = packageId ? await prisma.interactiveApplicationPackage.findUniqueOrThrow({ where: { id: packageId } }) : null;
    const pageVersion = applicationVersionNumberSchema.safeParse(page?.version);
    const versionLabel = application.developmentOnly ? "0.0.0" : pageVersion.success ? pageVersion.data : latest?.versionLabel ?? "1.0.0";
    const copy = await prisma.applicationInstallation.findUnique({ where: { applicationId: application.id } });
    let instructions = application.instructions;
    if (page && !copy) {
      const manifest = interactiveApplicationManifestSchema.parse(page.manifestJson);
      instructions = interactiveApplicationRuntimeInstructions(manifest.instructions ?? interactiveApplicationBaseInstructions(manifest.name), manifest);
    }
    const versionId = pending?.id ?? randomUUID();
    if (!pending) await prisma.applicationVersion.create({ data: {
      id: versionId, applicationId: application.id, versionLabel, versionNumber: (latest?.versionNumber ?? 0) + 1,
      purpose: application.developmentOnly ? "debug" : copy ? "installation" : "release", assetsReady: false, createdBy: application.ownerId, definitionJson: {},
    } });
    await publications.capture(application.ownerId, application.id, { version_number: versionLabel, usage_instructions: application.usageInstructions }, {
      conversionVersionId: versionId, purpose: application.developmentOnly ? "debug" : copy ? "installation" : "release", runtimeInstructions: instructions,
      ...(application.developmentOnly && packageId !== application.interactivePackageId ? { interactiveUpdate: {
        packageId: packageId!, name: application.name, description: application.description, iconPreset: application.iconPreset, iconObjectKey: application.iconObjectKey,
        capabilityIds: (await prisma.applicationCapability.findMany({ where: { applicationId: application.id }, orderBy: { selectionOrder: "asc" } })).map(item => item.capabilityId),
        knowledgeBaseIds: (await prisma.applicationKnowledgeBase.findMany({ where: { applicationId: application.id }, orderBy: { selectionOrder: "asc" } })).map(item => item.knowledgeBaseId),
        mcpServerIds: (await prisma.applicationMcpServer.findMany({ where: { applicationId: application.id }, orderBy: { selectionOrder: "asc" } })).map(item => item.mcpServerId),
      } } : {}),
      complete: async (tx, version) => {
        // Use the same database clock as the migration marker, even outside UTC.
        await tx.$executeRaw`INSERT INTO application_runtime_installations (owner_id, application_id, version_id, channel)
          VALUES (${application.ownerId}::uuid, ${application.id}::uuid, ${version.id}::uuid, 'direct')
          ON CONFLICT (owner_id, application_id) DO UPDATE SET version_id = EXCLUDED.version_id, updated_at = CURRENT_TIMESTAMP`;
      },
    });
  }
  // Existing service users with no admitted snapshot used the shared version.
  // Only pre-upgrade tasks qualify; opening a new card never creates an install.
  const tasks = await prisma.$queryRaw<Array<Pick<Conversation, "ownerId" | "applicationChannel" | "applicationVersionId"> & {
    applicationId: string; applicationOwnerId: string; publishedVersionId: string | null; ownerVersionId: string | null;
  }>>(Prisma.sql`
    SELECT DISTINCT ON (c.owner_id, c.application_id)
      c.owner_id AS "ownerId", c.application_id AS "applicationId", c.application_channel AS "applicationChannel",
      c.application_version_id AS "applicationVersionId", a.owner_id AS "applicationOwnerId",
      a.published_version_id AS "publishedVersionId", owner_install.version_id AS "ownerVersionId"
    FROM conversations c JOIN applications a ON a.id = c.application_id CROSS JOIN (${installationMigration}) m
    LEFT JOIN application_runtime_installations owner_install ON owner_install.owner_id = a.owner_id AND owner_install.application_id = a.id
    WHERE a.status <> 'deleted' AND NOT a.development_only
      AND ${predatesInstallationMigration(Prisma.sql`a.created_at`)}
      AND ${predatesInstallationMigration(Prisma.sql`c.created_at`)}
      AND NOT EXISTS (SELECT 1 FROM application_runtime_installations i WHERE i.owner_id = c.owner_id AND i.application_id = c.application_id)
    ORDER BY c.owner_id, c.application_id, c.updated_at DESC, c.id
  `);
  for (const task of tasks) {
    const center = task.applicationChannel === "center" ? await prisma.applicationRelease.findFirst({ where: { applicationId: task.applicationId, status: "approved" }, orderBy: { reviewedAt: "desc" } }) : null;
    // Before snapshots existed, admitted service tasks read the creator's live
    // configuration. Preserve that upgrade-time configuration; execution still
    // rechecks grants, listing status and external-session authorization.
    const versionId = task.applicationVersionId ?? center?.versionId ?? task.publishedVersionId ?? task.ownerVersionId;
    if (!versionId && !input.apply) { if (task.ownerId !== task.applicationOwnerId) consumers++; continue; }
    if (!versionId) throw new Error("MIGRATION_APPLICATION_VERSION_UNRESOLVED");
    await publications.readVersion(task.applicationId, versionId);
    consumers++;
    if (input.apply) await prisma.applicationRuntimeInstallation.create({ data: { ownerId: task.ownerId, applicationId: task.applicationId, versionId, channel: task.applicationChannel ?? "direct" } });
  }
  return { owners, consumers, debug, applied: input.apply };
}

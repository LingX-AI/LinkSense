import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

export const applicationEnvironmentConversionMarker = ".application-environment-conversion.json";
export const installationMigrationName = "20260918130000_application_runtime_installations";

export const installationMigration = Prisma.sql`
  SELECT started_at, finished_at, finished_at AT TIME ZONE 'UTC' AS prisma_cutoff
  FROM _prisma_migrations WHERE migration_name = ${installationMigrationName}
    AND finished_at IS NOT NULL AND rolled_back_at IS NULL
`;

// Prisma's pg adapter writes millisecond UTC wall times without an offset. Sub-millisecond
// values cannot come from a JS Date and retain the database clock used by historical SQL.
function predatesInstallationMigration(createdAt: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE WHEN ${createdAt} = date_trunc('milliseconds', ${createdAt})
    THEN ${createdAt}::timestamp <= m.prisma_cutoff ELSE ${createdAt} <= m.finished_at END`;
}

// A database default can land on a whole millisecond too. New service tasks
// require an installed version. Only unversioned tasks can disambiguate the
// two clocks without treating a new, unused draft as a legacy installation.
export const legacyApplicationTask = Prisma.sql`
  (${predatesInstallationMigration(Prisma.sql`a.created_at`)} OR
    (c.application_version_id IS NULL AND a.created_at <= m.finished_at))
  AND (${predatesInstallationMigration(Prisma.sql`c.created_at`)} OR
    (c.application_version_id IS NULL AND c.created_at <= m.finished_at))
`;

// Only the migration itself seeded installations that still need an owner snapshot.
export const pendingApplicationOwners = Prisma.sql`
  FROM applications a CROSS JOIN (${installationMigration}) m
  LEFT JOIN application_runtime_installations i ON i.owner_id = a.owner_id AND i.application_id = a.id
  WHERE a.status <> 'deleted' AND (
    (i.version_id IS NULL AND (
      ${predatesInstallationMigration(Prisma.sql`a.created_at`)}
      OR EXISTS (SELECT 1 FROM conversations c WHERE c.application_id = a.id AND ${legacyApplicationTask})
    ))
    OR (i.updated_at >= m.started_at AND i.updated_at < m.finished_at)
  )
`;

export async function assertRuntimeLayoutReady(prisma: PrismaClient, userDataRoot: string): Promise<void> {
  const applicationConversion = await lstat(join(userDataRoot, applicationEnvironmentConversionMarker)).catch(error => {
    if (error.code === "ENOENT") return null; throw error;
  });
  if (applicationConversion) throw new Error("MIGRATION_APPLICATION_ENVIRONMENT_REQUIRED");
  const marker = await lstat(join(userDataRoot, ".runtime-conversion.json")).catch(error => {
    if (error.code === "ENOENT") return null; throw error;
  });
  const [legacyTasks, pendingPublications] = await Promise.all([
    prisma.conversation.count({ where: { workspaceRelPath: { contains: "/home/workspaces/" } } }),
    prisma.applicationVersion.count({ where: { assetsReady: false } }),
  ]);
  if (marker || legacyTasks || pendingPublications) throw new Error("MIGRATION_PROJECT_RUNTIME_REQUIRED");
  const pending = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT c.id FROM conversations c WHERE c.application_id IS NOT NULL
      AND c.workspace_rel_path <> c.owner_id::text || '/services/' || c.application_id::text || '/home/workspace'
    UNION ALL
    SELECT a.id ${pendingApplicationOwners} AND NOT a.development_only
    UNION ALL
    SELECT c.id FROM conversations c JOIN applications a ON a.id = c.application_id AND a.status <> 'deleted'
      LEFT JOIN application_runtime_installations i ON i.owner_id = c.owner_id AND i.application_id = c.application_id
      WHERE i.version_id IS NULL AND (a.development_only = false OR EXISTS (SELECT 1 FROM conversation_turns t WHERE t.conversation_id = c.id))
    LIMIT 1
  `);
  if (pending.length) throw new Error("MIGRATION_APPLICATION_ENVIRONMENT_REQUIRED");
}

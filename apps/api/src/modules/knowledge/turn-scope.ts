import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import type { ApplicationService } from "../applications/service.js";
import type { KnowledgeService } from "./service.js";
import type { TurnKnowledgeScopeResolver } from "./internal-search.js";
import type { KnowledgeActor } from "./types.js";

export type KnowledgeTurnLocator = {
  ownerId: string;
  conversationId: string;
  turnId: string;
};

export type KnowledgeTurnDatabase = Pick<
  PrismaClient,
  "conversationTurn" | "conversationTurnStartIntent" | "user"
>;

export type TurnKnowledgeActor =
  | KnowledgeActor
  | { id: string; role: "external"; status: "active"; requestedIds: string[] };

// 原文下载需要平台账号，应用委托只用于本轮检索。
export async function resolveKnowledgeTurnActor(
  prisma: KnowledgeTurnDatabase,
  input: KnowledgeTurnLocator,
): Promise<KnowledgeActor> {
  const actor = await resolveKnowledgeRetrievalActor(prisma, input);
  if (actor.role === "external") throw new AppError("FORBIDDEN");
  return actor;
}

export async function resolveKnowledgeRetrievalActor(
  prisma: KnowledgeTurnDatabase,
  input: KnowledgeTurnLocator,
): Promise<TurnKnowledgeActor> {
  const [turn, startIntent, user] = await Promise.all([
    prisma.conversationTurn.findFirst({
      where: {
        id: input.turnId,
        conversationId: input.conversationId,
        submittedBy: input.ownerId,
        status: "running",
      },
      select: { id: true, knowledgeBaseIdsJson: true },
    }),
    prisma.conversationTurnStartIntent.findFirst({
      where: {
        projectionTurnId: input.turnId,
        conversationId: input.conversationId,
        ownerId: input.ownerId,
        runnerStatus: "runner_succeeded",
      },
      select: { projectionTurnId: true, knowledgeBaseIdsJson: true },
    }),
    prisma.user.findUnique({
      where: { id: input.ownerId },
      select: { id: true, role: true, status: true },
    }),
  ]);
  if (turn === null && startIntent === null) throw new AppError("FORBIDDEN");
  if (user === null) {
    // 快照只提供候选库，应用服务在每次访问时重新验证会话与授权。
    const ids = startIntent?.knowledgeBaseIdsJson ?? turn?.knowledgeBaseIdsJson;
    return {
      id: input.ownerId,
      role: "external",
      status: "active",
      requestedIds: Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === "string")
        : [],
    };
  }
  if ((user.role !== "user" && user.role !== "admin") || user.status !== "active") {
    throw new AppError("FORBIDDEN");
  }
  return { id: user.id, role: user.role, status: "active" };
}

/** User access is live; delegated application access remains bound to this turn. */
export function createTurnKnowledgeScopeResolver(
  knowledge: Pick<
    KnowledgeService,
    | "getTurnRetrievalScope"
    | "listDocuments"
    | "listDocumentsForAuthorizedApplicationTurn"
    | "getParsedContentChunk"
    | "getParsedContentChunkForAuthorizedApplicationTurn"
  >,
  applications: Pick<ApplicationService, "resolveUsableKnowledgeBaseIdsForTurn">,
): TurnKnowledgeScopeResolver {
  return {
    async getTurnRetrievalScope(actor, locator) {
      const direct = actor.role === "external"
        ? { requested_ids: actor.requestedIds, usable_ids: [] }
        : await knowledge.getTurnRetrievalScope(actor, locator);
      const applicationIds =
        await applications.resolveUsableKnowledgeBaseIdsForTurn(
          actor.id,
          locator,
          direct.requested_ids,
        );
      const authorized = new Set([...direct.usable_ids, ...applicationIds]);
      const usable = [
        ...new Set([
          ...direct.requested_ids.filter((id) => authorized.has(id)),
          ...direct.usable_ids,
        ]),
      ];
      const usableSet = new Set(usable);
      return {
        requested_ids: direct.requested_ids,
        usable_ids: usable,
        unavailable_ids: direct.requested_ids.filter(
          (id) => !usableSet.has(id),
        ),
      };
    },
    listDocuments: async (actor, knowledgeBaseId, request) => {
      const applicationIds =
        await applications.resolveUsableKnowledgeBaseIdsForTurn(
          actor.id,
          { turnId: request.turnId },
          [knowledgeBaseId],
        );
      if (applicationIds.includes(knowledgeBaseId))
        return knowledge.listDocumentsForAuthorizedApplicationTurn(
          knowledgeBaseId,
          request,
        );
      if (actor.role === "external") throw new AppError("FORBIDDEN");
      return knowledge.listDocuments(actor, knowledgeBaseId, request);
    },
    getParsedContentChunk: async (
      actor,
      knowledgeBaseId,
      documentId,
      documentVersionId,
      request,
    ) => {
      const applicationIds =
        await applications.resolveUsableKnowledgeBaseIdsForTurn(
          actor.id,
          { turnId: request.turnId },
          [knowledgeBaseId],
        );
      if (applicationIds.includes(knowledgeBaseId))
        return knowledge.getParsedContentChunkForAuthorizedApplicationTurn(
          knowledgeBaseId,
          documentId,
          documentVersionId,
          request,
        );
      if (actor.role === "external") throw new AppError("FORBIDDEN");
      return knowledge.getParsedContentChunk(
        actor,
        knowledgeBaseId,
        documentId,
        documentVersionId,
        request,
      );
    },
  };
}

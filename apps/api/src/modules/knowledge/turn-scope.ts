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

export async function resolveKnowledgeTurnActor(
  prisma: KnowledgeTurnDatabase,
  input: KnowledgeTurnLocator,
): Promise<KnowledgeActor> {
  const [turn, startIntent, user] = await Promise.all([
    prisma.conversationTurn.findFirst({
      where: {
        id: input.turnId,
        conversationId: input.conversationId,
        submittedBy: input.ownerId,
        status: "running",
      },
      select: { id: true },
    }),
    prisma.conversationTurnStartIntent.findFirst({
      where: {
        projectionTurnId: input.turnId,
        conversationId: input.conversationId,
        ownerId: input.ownerId,
        runnerStatus: "runner_succeeded",
      },
      select: { projectionTurnId: true },
    }),
    prisma.user.findUnique({
      where: { id: input.ownerId },
      select: { id: true, role: true, status: true },
    }),
  ]);
  if (
    (turn === null && startIntent === null) ||
    user === null ||
    (user.role !== "user" && user.role !== "admin") ||
    user.status !== "active"
  ) {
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
      const direct = await knowledge.getTurnRetrievalScope(actor, locator);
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
      return applicationIds.includes(knowledgeBaseId)
        ? knowledge.listDocumentsForAuthorizedApplicationTurn(
            knowledgeBaseId,
            request,
          )
        : knowledge.listDocuments(actor, knowledgeBaseId, request);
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
      return applicationIds.includes(knowledgeBaseId)
        ? knowledge.getParsedContentChunkForAuthorizedApplicationTurn(
            knowledgeBaseId,
            documentId,
            documentVersionId,
            request,
          )
        : knowledge.getParsedContentChunk(
            actor,
            knowledgeBaseId,
            documentId,
            documentVersionId,
            request,
          );
    },
  };
}

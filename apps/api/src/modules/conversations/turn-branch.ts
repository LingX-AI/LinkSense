import { Prisma } from "../../generated/prisma/client.js";

type ConversationBranch = { codexThreadId: string | null; ownerId: string };
type TurnBranch = { codexThreadId: string | null; codexTurnId: string | null; submittedBy: string };

// The conversation's native ID identifies the retained pre-V2 branch only.
export function visibleConversationTurnWhere(conversation: ConversationBranch): Prisma.ConversationTurnWhereInput {
  const projected = { codexThreadId: null, codexTurnId: null, submittedBy: conversation.ownerId };
  return conversation.codexThreadId
    ? { OR: [{ codexThreadId: conversation.codexThreadId }, projected] }
    : projected;
}

export function isVisibleConversationTurn(conversation: ConversationBranch, turn: TurnBranch): boolean {
  return turn.codexThreadId !== null
    ? turn.codexThreadId === conversation.codexThreadId
    : turn.codexTurnId === null && turn.submittedBy === conversation.ownerId;
}

export function visibleConversationTurnSql(
  conversationAlias: "c" | "conversation",
  turnAlias: "t" | "turn" | "message_turn" | "file_turn" | "event_turn",
): Prisma.Sql {
  const conversation = Prisma.raw(conversationAlias);
  const turn = Prisma.raw(turnAlias);
  return Prisma.sql`(
    ${turn}.codex_thread_id = NULLIF(${conversation}.codex_thread_id, '')
    OR (${turn}.codex_thread_id IS NULL AND ${turn}.codex_turn_id IS NULL AND ${turn}.submitted_by = ${conversation}.owner_id)
  )`;
}

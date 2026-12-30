import { conversationShareCreateSchema } from "@linksense/shared";
import { describe, expect, it, vi } from "vitest";

import { ConversationShareService } from "../src/modules/conversations/sharing.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const CONVERSATION_ID = "20000000-0000-4000-8000-000000000001";
const SHARE_ID = "30000000-0000-4000-8000-000000000001";
const TURN_ID = "40000000-0000-4000-8000-000000000001";
const MESSAGE_ID = "50000000-0000-4000-8000-000000000001";

describe("ConversationShareService", () => {
  it("projects a bounded owner page with no stored content", async () => {
    const $queryRaw = vi.fn(async () => Array.from({ length: 21 }, () => ({
      id: SHARE_ID, created_at: shareRow().createdAt, expires_at: null, content: "confidential",
    })))
    const service = new ConversationShareService({ $queryRaw } as never, { get: vi.fn() }, (_input, send) => send())
    const page = await service.list(OWNER_ID, CONVERSATION_ID, 20)
    expect($queryRaw).toHaveBeenCalledWith(expect.anything(), OWNER_ID, CONVERSATION_ID, expect.any(String), 20)
    expect(page.has_more).toBe(true)
    expect(page.links).toHaveLength(20)
    expect(JSON.stringify(page)).not.toContain("confidential")
  })

  it("enforces an optional lifetime and owner revocation without deleting historical content", async () => {
    const original = conversationDetail()
    const row = { ...shareRow(), snapshotJson: {} as Record<string, unknown> }
    const prisma = {
      conversationShare: {
        create: vi.fn(async ({ data }: { data: { snapshotJson: Record<string, unknown> } }) => {
          row.snapshotJson = data.snapshotJson
          return row
        }),
        findUnique: vi.fn(async () => row),
        findFirst: vi.fn(async ({ where }: { where: typeof row }) =>
          where.ownerId === row.ownerId && where.conversationId === row.conversationId && where.id === row.id ? row : null),
        update: vi.fn(async ({ data }: { data: { snapshotJson: Record<string, unknown> } }) => {
          row.snapshotJson = data.snapshotJson
        }),
      },
      auditLog: { create: vi.fn() },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    }
    const service = new ConversationShareService(prisma as never, { get: async () => original }, (_input, send) => send())
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-09-03T04:00:00.000Z"))
      const input = conversationShareCreateSchema.parse({ snapshot: original, expires_in_days: 1 })
      expect((await service.create(OWNER_ID, CONVERSATION_ID, input)).expires_at).toBe("2026-09-04T04:00:00.000Z")
      expect((await service.get(SHARE_ID)).snapshot).toEqual(input.snapshot)
      vi.advanceTimersByTime(86_400_000)
      await expect(service.get(SHARE_ID)).rejects.toMatchObject({ code: "CONVERSATION_NOT_FOUND" })
      row.snapshotJson = original
      await expect(service.revoke(TURN_ID, CONVERSATION_ID, SHARE_ID)).rejects.toMatchObject({ code: "CONVERSATION_NOT_FOUND" })
      expect(prisma.conversationShare.update).not.toHaveBeenCalled()
      expect(await service.get(SHARE_ID)).toHaveProperty("id", SHARE_ID)
      await service.revoke(OWNER_ID, CONVERSATION_ID, SHARE_ID)
      await service.revoke(OWNER_ID, CONVERSATION_ID, SHARE_ID)
      expect(prisma.auditLog.create).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(SHARE_ID)
      expect(row.snapshotJson.messages).toEqual(original.messages)
      await expect(service.get(SHARE_ID)).rejects.toMatchObject({ code: "CONVERSATION_NOT_FOUND" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("inspects the frozen title, message and filename before publishing the share", async () => {
    const input = conversationShareCreateSchema.parse({ snapshot: conversationDetail() });
    input.snapshot.conversation.title = "Private quote";
    input.snapshot.conversation.updated_at = "Private metadata";
    const create = vi.fn();
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      { get: vi.fn(async () => conversationDetail()) },
      async (check) => {
        expect(check.content()).toEqual(expect.arrayContaining([
          "Private quote", "Private metadata", ...input.snapshot.messages.map(m => m.content_text),
          ...input.snapshot.files.map(f => f.filename),
        ]));
        throw new Error("blocked");
      },
    );
    await expect(service.create(OWNER_ID, CONVERSATION_ID, input)).rejects.toThrow("blocked");
    expect(create).not.toHaveBeenCalled();
  });

  it("serves readable descriptions without resource bindings from stored rich snapshots", async () => {
    const fileId = "60000000-0000-4000-8000-000000000042";
    const source = conversationDetail();
    const message = source.messages[2]!;
    message.content_text = `\`\`\`json-render\n${JSON.stringify({
      version: 1, summary: "The analysis is complete.",
      spec: { root: "result", elements: {
        result: { type: "Panel", props: { title: "Deliverables" }, children: ["files"] },
        files: { type: "ResourceList", props: { title: "Report", items: [{ fileId, label: "Quarterly analysis" }] } },
      } },
    })}\n\`\`\``;
    const service = new ConversationShareService(
      { conversationShare: { findUnique: vi.fn(async () => ({ ...shareRow(), snapshotJson: source })) } } as never,
      { get: vi.fn() },
      (_input, send) => send(),
    );
    const saved = await service.get(SHARE_ID);
    const answer = saved.snapshot.messages.find((item) => item.id === message.id);
    expect(answer?.content_text).toContain("Quarterly analysis");
    expect(answer?.content_text).not.toContain(fileId);
    expect(answer?.content_text).not.toContain("json-render");
  });

  it("shares a completed plan from the preview even when the native event excludes it from the source share projection", async () => {
    const detail = conversationDetail();
    const plan = {
      ...detail.messages[2]!,
      content_text: "Confirmed analysis plan",
    };
    const source = {
      ...detail,
      messages: [detail.messages[0]!, plan],
      files: [],
      events: [
        {
          event_type: "item/completed",
          payload: {
            schema_version: 2,
            source: "codex_app_server",
            method: "item/completed",
            params: {
              item: { type: "plan", id: "native-plan", text: plan.content_text },
            },
            local: { message_id: plan.id },
          },
        },
      ],
    };
    // The task client projects completed native plans as visible final output.
    const input = conversationShareCreateSchema.parse({
      snapshot: {
        ...source,
        messages: [
          source.messages[0],
          { ...plan, phase: "final_answer", output_kind: "plan" },
        ],
        events: [],
      },
    });
    expect(
      input.snapshot.messages.map((message) => message.content_text),
    ).toContain(plan.content_text);
    const create = vi.fn(async () => shareRow());
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      { get: vi.fn(async () => source) },
      (_input, send) => send(),
    );

    await expect(
      service.create(OWNER_ID, CONVERSATION_ID, input),
    ).resolves.toMatchObject({ url_path: `/share/${SHARE_ID}` });
    expect(create).toHaveBeenCalledWith({
      data: {
        conversationId: CONVERSATION_ID,
        ownerId: OWNER_ID,
        titleSnapshot: input.snapshot.conversation.title,
        snapshotJson: input.snapshot,
      },
    });
  });

  it("keeps a frozen answer shareable after a later final answer in the same turn", async () => {
    const source = conversationDetail();
    const input = conversationShareCreateSchema.parse({ snapshot: source });
    source.messages.push({
      id: "50000000-0000-4000-8000-000000000099",
      role: "assistant",
      phase: "final_answer",
      content_text: "Later final answer outside the preview",
      turn_id: TURN_ID,
      sequence_no: 4,
      created_at: "2026-09-03T04:01:00.000Z",
      updated_at: "2026-09-03T04:01:00.000Z",
    });
    source.events.push({
      ...source.events[1]!,
      payload: {
        ...source.events[1]!.payload,
        local: { message_id: "50000000-0000-4000-8000-000000000099" },
      },
    });
    const create = vi.fn(async () => shareRow());
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      { get: vi.fn(async () => source) },
      (_input, send) => send(),
    );

    await expect(
      service.create(OWNER_ID, CONVERSATION_ID, input),
    ).resolves.toMatchObject({ id: SHARE_ID });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ snapshotJson: input.snapshot }),
    });
    expect(JSON.stringify(create.mock.calls)).not.toContain(
      "Later final answer outside the preview",
    );
  });

  it("creates separate immutable links and never adds messages outside the submitted preview", async () => {
    const source = conversationDetail();
    const firstInput = conversationShareCreateSchema.parse({
      snapshot: source,
    });
    const rows = new Map<string, ReturnType<typeof shareRow>>();
    const create = vi.fn(
      async ({
        data,
      }: {
        data: Pick<
          ReturnType<typeof shareRow>,
          "snapshotJson" | "titleSnapshot"
        >;
      }) => {
        const row = {
          ...shareRow(),
          ...data,
          id: rows.size ? "30000000-0000-4000-8000-000000000002" : SHARE_ID,
        };
        rows.set(row.id, structuredClone(row));
        return row;
      },
    );
    const reader = { get: vi.fn(async () => source) };
    const service = new ConversationShareService(
      {
        conversationShare: {
          create,
          findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
            rows.get(where.id),
          ),
        },
      } as never,
      reader,
      (_input, send) => send(),
    );

    source.messages.push({
      ...source.messages[0]!,
      id: "50000000-0000-4000-8000-000000000099",
      content_text: "Later private message",
    });
    source.messages[2]!.content_text = "Edited answer";
    source.conversation.title = "New title";
    source.files.push({
      ...source.files[0]!,
      id: "60000000-0000-4000-8000-000000000099",
      filename: "later-private.md",
    });

    const first = await service.create(OWNER_ID, CONVERSATION_ID, firstInput);
    const second = await service.create(
      OWNER_ID,
      CONVERSATION_ID,
      conversationShareCreateSchema.parse({ snapshot: source }),
    );
    expect(first.id).not.toBe(second.id);
    reader.get.mockClear();
    const savedFirst = await service.get(first.id);
    const savedSecond = await service.get(second.id);
    expect(savedFirst.snapshot).toEqual(firstInput.snapshot);
    expect(savedFirst.title).toBe("Shared task");
    expect(savedFirst.snapshot?.files.map((file) => file.filename)).toEqual([
      "result.md",
    ]);
    expect(
      savedSecond.snapshot?.messages.map((message) => message.content_text),
    ).toContain("Later private message");
    expect(savedSecond.title).toBe("New title");
    expect(reader.get).not.toHaveBeenCalled();
  });

  it.each(["conversation", "message", "file", "role", "turn"])(
    "rejects a preview with a forged %s",
    async (field) => {
      const input = conversationShareCreateSchema.parse({
        snapshot: conversationDetail(),
      });
      const foreignId = "90000000-0000-4000-8000-000000000001";
      if (field === "conversation") input.snapshot.conversation.id = foreignId;
      if (field === "message") input.snapshot.messages[0]!.id = foreignId;
      if (field === "file") input.snapshot.files[0]!.id = foreignId;
      if (field === "role") input.snapshot.messages[1]!.role = "user";
      if (field === "turn") input.snapshot.messages[0]!.turn_id = foreignId;
      const create = vi.fn();
      const service = new ConversationShareService(
        { conversationShare: { create } } as never,
        { get: vi.fn(async () => conversationDetail()) },
        (_input, send) => send(),
      );
      await expect(
        service.create(OWNER_ID, CONVERSATION_ID, input),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: "staged" },
    { pending_request_id: MESSAGE_ID },
  ])("rejects a preview claiming an unsubmitted file is ready: %j", async (state) => {
    const detail = conversationDetail();
    const input = conversationShareCreateSchema.parse({ snapshot: detail });
    const source = {
      ...detail,
      files: detail.files.map((file) => ({ ...file, ...state })),
    };
    const create = vi.fn();
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      { get: vi.fn(async () => source) },
      (_input, send) => send(),
    );

    await expect(
      service.create(OWNER_ID, CONVERSATION_ID, input),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(create).not.toHaveBeenCalled();
  });

  it("does not store a snapshot when source ownership is denied", async () => {
    const create = vi.fn();
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      { get: vi.fn().mockRejectedValue(new Error("access denied")) },
      (_input, send) => send(),
    );
    await expect(
      service.create(
        OWNER_ID,
        CONVERSATION_ID,
        conversationShareCreateSchema.parse({ snapshot: conversationDetail() }),
      ),
    ).rejects.toThrow("access denied");
    expect(create).not.toHaveBeenCalled();
  });

  it("stores a read-only snapshot without owner or runtime identifiers", async () => {
    const create = vi.fn(async (input: unknown) => {
      void input;
      return shareRow();
    });
    const reader = {
      get: vi.fn(async () => conversationDetail()),
    };
    const service = new ConversationShareService(
      { conversationShare: { create } } as never,
      reader,
      (_input, send) => send(),
    );

    const result = await service.create(
      OWNER_ID,
      CONVERSATION_ID,
      conversationShareCreateSchema.parse({ snapshot: conversationDetail() }),
    );

    expect(reader.get).toHaveBeenCalledWith(OWNER_ID, CONVERSATION_ID);
    expect(result).toMatchObject({
      id: SHARE_ID,
      conversation_id: CONVERSATION_ID,
      url_path: `/share/${SHARE_ID}`,
    });
    const storedSnapshot = (
      create.mock.calls[0]?.[0] as {
        data: {
          snapshotJson: {
            conversation: Record<string, unknown>;
            turns: Array<Record<string, unknown>>;
            files: Array<Record<string, unknown>>;
            messages: Array<Record<string, unknown>>;
            activities: Array<Record<string, unknown>>;
            events: Array<Record<string, unknown>>;
          };
        };
      }
    ).data.snapshotJson;
    expect(storedSnapshot.conversation).not.toHaveProperty("owner_id");
    expect(storedSnapshot.turns[0]).not.toHaveProperty("submitted_by");
    expect(storedSnapshot.turns[0]).not.toHaveProperty("codex_thread_id");
    expect(storedSnapshot.files[0]).not.toHaveProperty(
      "workspace_relative_path",
    );
    expect(storedSnapshot.files[0]).toMatchObject({ downloadable: false });
    expect(storedSnapshot.messages).toHaveLength(2);
    expect(
      storedSnapshot.messages.map((message) => message.content_text),
    ).toEqual(["Please fix the layout", "The layout is fixed."]);
    expect(storedSnapshot.activities).toEqual([]);
    expect(storedSnapshot.events).toEqual([]);
  });

  it("returns the stored snapshot without reading the source task again", async () => {
    const reader = { get: vi.fn() };
    const service = new ConversationShareService(
      {
        conversationShare: {
          findUnique: vi.fn(async () => ({
            ...shareRow(),
            snapshotJson: conversationDetail(),
          })),
        },
      } as never,
      reader,
      (_input, send) => send(),
    );

    const result = await service.get(SHARE_ID);

    expect(result.snapshot?.conversation.title).toBe("Shared task");
    expect(reader.get).not.toHaveBeenCalled();
  });

  it("does not reveal whether an unknown identifier belongs to a task", async () => {
    const service = new ConversationShareService(
      {
        conversationShare: { findUnique: vi.fn(async () => null) },
      } as never,
      { get: vi.fn() },
      (_input, send) => send(),
    );

    await expect(service.get(SHARE_ID)).rejects.toMatchObject({
      code: "CONVERSATION_NOT_FOUND",
    });
  });
});

function shareRow() {
  return {
    id: SHARE_ID,
    conversationId: CONVERSATION_ID,
    ownerId: OWNER_ID,
    titleSnapshot: "Shared task",
    snapshotJson: conversationDetail(),
    createdAt: new Date("2026-09-03T04:00:00.000Z"),
    updatedAt: new Date("2026-09-03T04:00:00.000Z"),
  };
}

function conversationDetail() {
  return {
    conversation: {
      id: CONVERSATION_ID,
      owner_id: OWNER_ID,
      title: "Shared task",
      title_source: "manual",
      execution_status: "completed",
      codex_thread_id: "thread-secret",
      created_at: "2026-09-03T03:58:00.000Z",
      updated_at: "2026-09-03T04:00:00.000Z",
    },
    messages: [
      {
        id: MESSAGE_ID,
        role: "user",
        content_text: "Please fix the layout",
        turn_id: TURN_ID,
        sequence_no: 1,
        created_at: "2026-09-03T03:58:00.000Z",
        updated_at: "2026-09-03T03:58:00.000Z",
      },
      {
        id: "50000000-0000-4000-8000-000000000002",
        role: "assistant",
        content_text: "Inspecting the implementation.",
        turn_id: TURN_ID,
        sequence_no: 2,
        phase: "commentary",
        created_at: "2026-09-03T03:59:00.000Z",
        updated_at: "2026-09-03T03:59:00.000Z",
      },
      {
        id: "50000000-0000-4000-8000-000000000004",
        role: "assistant",
        content_text: "The layout is fixed.",
        turn_id: TURN_ID,
        sequence_no: 3,
        created_at: "2026-09-03T04:00:00.000Z",
        updated_at: "2026-09-03T04:00:00.000Z",
      },
      {
        id: "50000000-0000-4000-8000-000000000003",
        role: "system",
        content_text: "Internal instruction",
        turn_id: TURN_ID,
      },
    ],
    turns: [
      {
        id: TURN_ID,
        status: "completed",
        submitted_by: OWNER_ID,
        codex_thread_id: "thread-secret",
        codex_turn_id: "turn-secret",
        started_at: "2026-09-03T03:58:00.000Z",
        completed_at: "2026-09-03T04:00:00.000Z",
      },
    ],
    files: [
      {
        id: "60000000-0000-4000-8000-000000000001",
        conversation_id: CONVERSATION_ID,
        turn_id: TURN_ID,
        kind: "artifact",
        status: "ready",
        filename: "result.md",
        size_bytes: 120,
        workspace_relative_path: "secret/result.md",
        minio_object_key: "secret-object-key",
        downloadable: true,
      },
    ],
    activities: [
      {
        id: "activity-secret",
        turn_id: TURN_ID,
        type: "conversation.tool.completed",
        label: "Internal tool call",
      },
    ],
    events: [
      {
        event_type: "item/completed",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "commentary-item",
              text: "Inspecting the implementation.",
              phase: "commentary",
            },
          },
          local: {
            message_id: "50000000-0000-4000-8000-000000000002",
          },
        },
      },
      {
        event_type: "item/completed",
        payload: {
          schema_version: 2,
          source: "codex_app_server",
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "final-item",
              text: "The layout is fixed.",
              phase: "final_answer",
            },
          },
          local: {
            message_id: "50000000-0000-4000-8000-000000000004",
          },
        },
      },
    ],
    turn_file_change_counts: { [TURN_ID]: 1 },
  };
}

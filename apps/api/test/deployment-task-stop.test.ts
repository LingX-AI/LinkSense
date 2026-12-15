import { describe, expect, it, vi } from "vitest";

import {
  interruptDeploymentTasks,
  listDeploymentInterruptTargets,
  parseDeploymentStopCommand,
} from "../src/operations/deployment-task-stop.js";

const target = {
  conversationId: "c87154ac-3272-4aa4-80c7-9c1db072a3d9",
  ownerId: "6bfbf104-e8fb-4a15-9239-f09bf729f33a",
  turnId: "native-turn",
};

describe("deployment task interruption", () => {
  it("requires explicit confirmation that producers and execution containers have stopped before settlement", () => {
    expect(parseDeploymentStopCommand(["interrupt"])).toBe("interrupt");
    expect(parseDeploymentStopCommand(["settle", "--runtime-stopped"])).toBe(
      "settle",
    );
    expect(() => parseDeploymentStopCommand(["settle"])).toThrow();
    expect(() =>
      parseDeploymentStopCommand(["settle", "--runtime-stopped", "extra"]),
    ).toThrow();
  });

  it("interrupts all native turns concurrently without submitting or replaying a turn", async () => {
    const requests: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      requests.push(String(url));
      expect(init?.method).toBe("POST");
      expect(init?.headers).toMatchObject({
        "x-linksense-owner-id": target.ownerId,
      });
      expect(JSON.parse(String(init?.body))).toEqual({ turnId: "native-turn" });
      return Response.json({ code: "TURN_INTERRUPT_REQUESTED" });
    });
    const result = await interruptDeploymentTasks(
      [
        target,
        { ...target, conversationId: "32912445-a5d0-4fd4-bcb0-f3fb4a3a6d01" },
      ],
      {
        baseUrl: "http://runner:4001",
        secret: "test-only-secret",
        signal: AbortSignal.timeout(1_000),
        fetcher,
      },
    );
    expect(result).toEqual({ requested: 2, unavailable: 0 });
    expect(requests).toHaveLength(2);
    expect(requests.every((url) => url.endsWith("/turns/interrupt"))).toBe(
      true,
    );
  });

  it("interrupts a mixed deployment by persisted harness and projection, preserving the native route", async () => {
    const conversationId = "48d71e84-4e93-435d-853d-b260b6dcf089";
    const projectionTurnId = "6e2c176a-afc4-42d7-b292-f82fb328706c";
    const runtimeGeneration = "9a75dc9a-50bc-4da6-8dfd-3df2142a9999";
    const turns = [
      { id: "b8b1fe4f-8993-4341-a15d-7cc348433061", conversationId: target.conversationId, submittedBy: target.ownerId, codexTurnId: target.turnId },
      { id: projectionTurnId, conversationId, submittedBy: target.ownerId, codexTurnId: null },
    ];
    const conversation = { id: conversationId, ownerId: target.ownerId, aiHarness: "pi", runtimeGeneration,
      workspaceRelPath: `${target.ownerId}/home/workspace` };
    const database = {
      conversationTurn: { findMany: vi.fn(async () => turns) },
      conversationTurnStartIntent: { findMany: vi.fn(async () => []) },
      conversation: { findMany: vi.fn(async () => [conversation]) },
    };
    const targets = await listDeploymentInterruptTargets(database as never);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ code: "TURN_INTERRUPT_REQUESTED" }));
    await expect(interruptDeploymentTasks(targets, {
      baseUrl: "http://runner:4001", secret: "fixture", signal: AbortSignal.timeout(1_000), fetcher,
    })).resolves.toEqual({ requested: 2, unavailable: 0 });
    const projected = fetcher.mock.calls.find(([url]) => String(url).endsWith(`/turns/start/${projectionTurnId}/interrupt`));
    expect(projected?.[1]?.headers).toMatchObject({
      "x-linksense-owner-id": target.ownerId,
      "x-linksense-ai-harness": "pi",
      "x-linksense-workspace": "workspace",
    });
    expect(JSON.parse(String(projected?.[1]?.body))).toEqual({ ownerId: target.ownerId, expectedRuntimeGeneration: runtimeGeneration });
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/turns/interrupt"))).toBe(true);
    conversation.ownerId = "75794acb-ac24-4127-ba4a-f92201b15764";
    expect(await listDeploymentInterruptTargets(database as never)).toEqual([target]);
  });

  it("does not project new columns when stopping a pre-harness installation", async () => {
    const db = {
      conversationTurn: { findMany: vi.fn(async () => [{ codexTurnId: target.turnId, conversationId: target.conversationId, submittedBy: target.ownerId }]) },
      conversationTurnStartIntent: { findMany: vi.fn(async () => []) },
      conversation: { findMany: vi.fn() },
    };
    expect(await listDeploymentInterruptTargets(db as never)).toEqual([target]);
    expect(db.conversation.findMany).not.toHaveBeenCalled();
  });

  it("uses one shared deadline for multiple unresponsive tasks and proceeds to forced shutdown", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        }),
    );
    const result = interruptDeploymentTasks([target, target, target], {
      baseUrl: "http://runner:4001",
      secret: "test-only-secret",
      signal: controller.signal,
      fetcher,
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    controller.abort();
    await expect(result).resolves.toEqual({ requested: 0, unavailable: 3 });
  });

  it("treats rejected or malformed interruption responses as unavailable, never as completed work", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error_code: "RUNNER_UNAVAILABLE" }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json({ success: true }));
    await expect(
      interruptDeploymentTasks([target, target], {
        baseUrl: "http://runner:4001",
        secret: "test-only-secret",
        signal: AbortSignal.timeout(1_000),
        fetcher,
      }),
    ).resolves.toEqual({ requested: 0, unavailable: 2 });
  });
});

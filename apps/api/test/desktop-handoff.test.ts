import { createHash } from "node:crypto";
import { DESKTOP_HANDOFF_KEY_HEADER, DESKTOP_HANDOFF_PATH } from "@linksense/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../src/lib/errors.js";
import { sendAppError } from "../src/lib/http.js";
import { DesktopHandoffRepository } from "../src/modules/desktop-handoff/repository.js";
import { desktopHandoffRoutes } from "../src/modules/desktop-handoff/routes.js";
import { DesktopHandoffService } from "../src/modules/desktop-handoff/service.js";
import { createRedisFixture } from "./fixtures/redis.js";

const repo = vi.hoisted(() => ({
  register: vi.fn(),
  device: vi.fn(),
  revoke: vi.fn(),
  saveSnapshot: vi.fn(),
  removeTask: vi.fn(),
  task: vi.fn(),
  history: vi.fn(),
  command: vi.fn(),
  enqueue: vi.fn(),
  expire: vi.fn(),
  pending: vi.fn(),
}));

vi.mock("../src/modules/desktop-handoff/repository.js", () => ({
  DesktopHandoffRepository: class {
    register = repo.register;
    device = repo.device;
    revoke = repo.revoke;
    saveSnapshot = repo.saveSnapshot;
    removeTask = repo.removeTask;
    task = repo.task;
    history = repo.history;
    command = repo.command;
    enqueue = repo.enqueue;
    expire = repo.expire;
    pending = repo.pending;
  },
}));

const accountId = "30000000-0000-4000-8000-000000000001";
const otherAccountId = "30000000-0000-4000-8000-000000000002";
const deviceId = "30000000-0000-4000-8000-000000000003";
const taskId = "30000000-0000-4000-8000-000000000004";
const requestId = "30000000-0000-4000-8000-000000000005";

const proof = "ab".repeat(32);
const proofHash = createHash("sha256").update(proof).digest("hex");
const deviceHeaders = { [DESKTOP_HANDOFF_KEY_HEADER]: proof, authorization: "primary" };
const device = { id: deviceId, ownerId: accountId, name: "Local test Mac" };
const task = { id: taskId, status: "idle", title: "Test task", updatedAt: new Date(0) };
const taskPath = `${DESKTOP_HANDOFF_PATH}/tasks/${taskId}`;
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.resetAllMocks();
});

async function fixture() {
  const redis = await createRedisFixture();
  const app = Fastify();
  cleanup.push(redis.close, () => app.close());
  app.decorate("authenticate", async (request) => {
    const token = request.headers.authorization;
    if (!token) throw new AppError("AUTH_REQUIRED");
    request.authUser = {
      id: token === "primary" ? accountId : otherAccountId,
      email: "handoff-fixture@example.test",
      name: "Desktop fixture",
      role: "user",
      status: "active",
      preferredLocale: "en-US",
      avatarObjectKey: null,
      authValidAfter: new Date(0),
    };
  });
  app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error));
  await app.register(desktopHandoffRoutes, {
    prefix: DESKTOP_HANDOFF_PATH,
    // The repository is replaced at the module boundary below the HTTP handlers.
    prisma: {} as ConstructorParameters<typeof DesktopHandoffRepository>[0],
    redis: { client: redis.client, duplicate: () => redis.client.duplicate() },
    publicBaseUrl: "https://example.test",
  });
  const service = new DesktopHandoffService(
    new DesktopHandoffRepository({} as ConstructorParameters<typeof DesktopHandoffRepository>[0]),
    redis,
    () => undefined,
  );
  return { app, service };
}

describe("desktop handoff routes", () => {
  it("authenticates registration and passes only a hash to storage", async () => {
    const { app } = await fixture();
    repo.register.mockResolvedValue(device);
    const url = `${DESKTOP_HANDOFF_PATH}/devices`;
    const payload = { name: device.name };
    const unauthenticated = await app.inject({ method: "POST", url, payload, headers: { [DESKTOP_HANDOFF_KEY_HEADER]: proof } });
    const missingProof = await app.inject({ method: "POST", url, payload, headers: { authorization: "primary" } });
    expect(unauthenticated.statusCode).toBe(401);
    expect(missingProof.statusCode).toBe(403);
    expect(repo.register).not.toHaveBeenCalled();

    const valid = await app.inject({ method: "POST", url, payload, headers: deviceHeaders });
    expect(valid.statusCode).toBe(200);
    expect(valid.headers["cache-control"]).toBe("no-store");
    expect(valid.json().data).toEqual({ id: deviceId, name: device.name });
    expect(repo.register).toHaveBeenCalledExactlyOnceWith(accountId, proofHash, device.name);
    expect(valid.body).not.toContain(proof);
  });

  it("validates snapshots and scopes local deletion to the authorized device", async () => {
    const { app } = await fixture();
    const url = `${DESKTOP_HANDOFF_PATH}/devices/${deviceId}/tasks/local-task`;
    const snapshot = { title: "Example", status: "completed", messages: [], history_truncated: false };
    repo.device.mockImplementation(async (owner: string, id: string, hash: string) => {
      if (owner !== accountId || id !== deviceId || hash !== proofHash) throw new AppError("NOT_FOUND");
      return device;
    });
    repo.saveSnapshot.mockResolvedValue(taskId);
    repo.removeTask.mockResolvedValue(taskId);
    const crossAccount = await app.inject({
      method: "PUT", url, payload: snapshot,
      headers: { ...deviceHeaders, authorization: "other" },
    });
    const invalid = await app.inject({
      method: "PUT", url, payload: { ...snapshot, path: "file://example.test/private" }, headers: deviceHeaders,
    });
    expect(crossAccount.statusCode).toBe(404);
    expect(invalid.statusCode).toBe(400);
    expect(repo.saveSnapshot).not.toHaveBeenCalled();

    const valid = await app.inject({ method: "PUT", url, payload: snapshot, headers: deviceHeaders });
    expect(valid.statusCode).toBe(200);
    expect(valid.json().data).toEqual({ id: taskId });
    expect(repo.saveSnapshot).toHaveBeenCalledExactlyOnceWith(device, "local-task", snapshot);

    const removed = await app.inject({ method: "DELETE", url, headers: deviceHeaders });
    expect(removed.statusCode).toBe(200);
    expect(repo.removeTask).toHaveBeenCalledExactlyOnceWith(device, "local-task");
  });

  it("reads the synced history offline for its owner and rejects new delivery", async () => {
    const { app } = await fixture();
    repo.task.mockImplementation(async (owner: string, id: string) => {
      if (owner !== accountId || id !== taskId) throw new AppError("NOT_FOUND");
      return { device, task };
    });
    repo.history.mockResolvedValue({
      messagesJson: [{ id: "message", role: "user", text: "Hello." }],
      historyTruncated: false,
    });
    repo.command.mockResolvedValue(null);

    const allowed = await app.inject({ url: taskPath, headers: { authorization: "primary" } });
    const denied = await app.inject({ url: taskPath, headers: { authorization: "other" } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().data).toMatchObject({
      id: taskId,
      online: false,
      messages: [{ text: "Hello." }],
    });
    expect(denied.statusCode).toBe(404);
    expect(repo.history).toHaveBeenCalledExactlyOnceWith(accountId, deviceId, taskId);

    const beforeOnline = await app.inject({
      method: "POST", url: `${taskPath}/messages`,
      payload: { request_id: requestId, text: "Continue" },
      headers: { authorization: "primary" },
    });
    expect(beforeOnline.statusCode).toBe(409);
    expect(repo.enqueue).not.toHaveBeenCalled();
  });

  it.each(["running", "waiting_for_approval"])("rejects a new follow-up while the online task is %s", async (status) => {
    const { app, service } = await fixture();
    repo.task.mockResolvedValue({ task: { ...task, status }, device });
    repo.command.mockResolvedValue(null);
    // Simulate an insert so a missing admission check fails as an accepted request.
    repo.enqueue.mockImplementation(async (_device, _taskId, input) => ({
      ...input, taskId, deviceId, ownerId: accountId, status: "pending",
    }));
    await service.connect(device);

    const response = await app.inject({
      method: "POST", url: `${taskPath}/messages`,
      payload: { request_id: requestId, text: "Continue" },
      headers: { authorization: "primary" },
    });
    expect(response.statusCode).toBe(409);
    expect(repo.enqueue).not.toHaveBeenCalled();
  });

  it("returns an established receipt for the same payload and rejects reuse with different text", async () => {
    const { app } = await fixture();
    repo.task.mockResolvedValue({ task, device });
    repo.command.mockResolvedValue({
      requestId, taskId, ownerId: accountId, deviceId,
      status: "accepted", textHash: createHash("sha256").update("Continue").digest("hex"),
    });
    const submit = (text: string) => app.inject({
      method: "POST", url: `${taskPath}/messages`, payload: { request_id: requestId, text },
      headers: { authorization: "primary" },
    });
    expect((await submit("Continue")).json().data).toEqual({ request_id: requestId, status: "accepted" });
    expect((await submit("Different content")).statusCode).toBe(409);
    expect(repo.enqueue).not.toHaveBeenCalled();
  });

  it("expires prior-connection work and never lets the old socket release the replacement lease", async () => {
    const { service } = await fixture();
    repo.expire.mockResolvedValue(undefined);

    const first = await service.connect(device);
    const second = await service.connect(device);
    expect(first).not.toBe(second);
    expect(repo.expire).toHaveBeenCalledWith(accountId, deviceId, { leaseId: first });
    expect(await service.isLeaseActive(device, first)).toBe(false);
    expect(await service.isLeaseActive(device, second)).toBe(true);
    expect(await service.renew(device, first)).toBe(false);

    await service.disconnect(device, first);
    expect(await service.isLeaseActive(device, second)).toBe(true);
    await service.disconnect(device, second);
    expect(await service.isLeaseActive(device, second)).toBe(false);
  });
});

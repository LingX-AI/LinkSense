import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationRuntimeGate } from "../src/modules/applications/runtime-gate.js";
import { AppError } from "../src/lib/errors.js";
import { hasActiveApplicationTasks } from "../src/modules/applications/publication-readiness.js";

function latch() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const readers = new Map<string, Set<string>>();
  const writers = new Map<string, string>();
  let sequence = 0;
  const store = {
    acquireUserRuntimeLease: vi.fn(async (key: string) => {
      if (writers.has(key)) return null;
      const token = String(++sequence);
      const tokens = readers.get(key) ?? new Set<string>(); tokens.add(token); readers.set(key, tokens);
      return token;
    }),
    renewUserRuntimeLease: vi.fn(async () => true),
    releaseUserRuntimeLease: vi.fn(async (key: string, token: string) => { readers.get(key)?.delete(token); }),
    acquireUserLifecycleLock: vi.fn(async (key: string) => {
      if (writers.has(key) || readers.get(key)?.size) return null;
      const token = String(++sequence); writers.set(key, token); return token;
    }),
    renewUserLifecycleLock: vi.fn(async () => true),
    releaseUserLifecycleLock: vi.fn(async (key: string, token: string) => { if (writers.get(key) === token) writers.delete(key); }),
  };
  const prisma = { $queryRaw: vi.fn(async () => [] as Array<{ id: string }>),
    user: { findUnique: vi.fn(async () => ({ status: "active" })) },
    conversation: { findMany: vi.fn(async () => [{ id: "idle-task" }]) } };
  const close = vi.fn(async () => {});
  return { store, prisma, close, gate: new ApplicationRuntimeGate(prisma as never, store, close) };
}

describe("application runtime installation gate", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("waits for a transient account lock before publishing exactly once", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.store.acquireUserRuntimeLease.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const publish = vi.fn(async () => "1.0.3");
    const result = expect(f.gate.change("user", "app", publish, false, { waitForOwner: true })).resolves.toBe("1.0.3");
    await vi.advanceTimersByTimeAsync(75);
    expect(f.store.acquireUserLifecycleLock).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50);
    await result;
    expect(publish).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.store.releaseUserRuntimeLease).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not publish if a task starts or the account is disabled while waiting", async () => {
    vi.useFakeTimers();
    for (const disabled of [false, true]) {
      const f = fixture();
      f.store.acquireUserRuntimeLease.mockResolvedValueOnce(null);
      const publish = vi.fn();
      const result = expect(f.gate.change("user", "app", publish, false, { waitForOwner: true }))
        .rejects.toMatchObject({ code: disabled ? "USER_DISABLED" : "APPLICATION_RUNTIME_BUSY" });
      await vi.advanceTimersByTimeAsync(10);
      if (disabled) f.prisma.user.findUnique.mockResolvedValue({ status: "disabled" });
      else f.prisma.$queryRaw.mockResolvedValue([{ id: "new-task" }]);
      await vi.advanceTimersByTimeAsync(50);
      await result;
      expect(f.close).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(f.store.releaseUserRuntimeLease).toHaveBeenCalledOnce();
    }
  });

  it("reports a prolonged account lock without trying to write or delaying other admission paths", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.store.acquireUserRuntimeLease.mockResolvedValue(null);
    const publish = vi.fn();
    await expect(f.gate.change("user", "app", publish, false, { waitForReaders: false }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.store.acquireUserRuntimeLease).toHaveBeenCalledOnce();
    const result = expect(f.gate.change("user", "app", publish, false, { waitForOwner: true }))
      .rejects.toMatchObject({ code: "APPLICATION_SAVE_BUSY" });
    await vi.advanceTimersByTimeAsync(20_000);
    await result;
    expect(f.store.acquireUserLifecycleLock).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not retry a conflicting write after the account lock has been acquired", async () => {
    const f = fixture();
    const conflict = new AppError("CONFLICT");
    const publish = vi.fn().mockRejectedValue(conflict);
    await expect(f.gate.change("user", "app", publish, false, { waitForOwner: true })).rejects.toBe(conflict);
    expect(publish).toHaveBeenCalledOnce();
    expect(f.store.releaseUserLifecycleLock).toHaveBeenCalledOnce();
    expect(f.store.releaseUserRuntimeLease).toHaveBeenCalledOnce();
  });

  it("still rejects publication when a task starts after the dialog's readiness check", async () => {
    const f = fixture();
    await expect(hasActiveApplicationTasks(f.prisma as never, "user", "app")).resolves.toBe(false);
    f.prisma.$queryRaw.mockResolvedValue([{ id: "new-task" }]);
    const publish = vi.fn(async () => {});
    await expect(f.gate.change("user", "app", publish)).rejects.toMatchObject({ code: "APPLICATION_RUNTIME_BUSY" });
    expect(publish).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
  });
  it("allows parallel tasks in the same environment but rejects installation until admission finishes", async () => {
    const f = fixture(); const entered = latch(); const release = latch(); const starts: number[] = [];
    const first = f.gate.start("user", "app", async () => { starts.push(1); entered.resolve(); await release.promise; });
    await entered.promise;
    await f.gate.start("user", "app", async () => { starts.push(2); });
    expect(starts).toEqual([1, 2]);
    await expect(f.gate.change("user", "app", async () => {})).rejects.toMatchObject({ code: "APPLICATION_RUNTIME_BUSY" });
    release.resolve(); await first;
    await f.gate.change("user", "app", async () => {});
    expect(f.close).toHaveBeenCalledWith("user", "idle-task");
  });

  it("blocks new starts and competing installs only in the updating environment", async () => {
    const f = fixture(); const entered = latch(); const release = latch();
    const install = f.gate.change("user", "app", async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    await expect(f.gate.start("user", "app", async () => {})).rejects.toMatchObject({ code: "APPLICATION_RUNTIME_UPDATING" });
    await expect(f.gate.change("user", "app", async () => {})).rejects.toMatchObject({ code: "APPLICATION_RUNTIME_BUSY" });
    await expect(f.gate.start("user", "app", async () => {}, true)).rejects.toMatchObject({ code: "APPLICATION_DEVELOPMENT_RUNTIME_UPDATING" });
    await f.gate.start("other-user", "app", async () => {});
    await f.gate.start("user", "private-preview-app", async () => {});
    release.resolve(); await install;
    await f.gate.start("user", "app", async () => {});
  });

  it("rejects even one unfinished task or start intent without closing processes or modifying resources", async () => {
    const f = fixture(); f.prisma.$queryRaw.mockResolvedValue([{ id: "running-task" }]); const change = vi.fn();
    await expect(f.gate.change("user", "app", change)).rejects.toMatchObject({ code: "APPLICATION_RUNTIME_BUSY" });
    await expect(f.gate.change("user", "preview", change, true)).rejects.toMatchObject({ code: "APPLICATION_DEVELOPMENT_TEST_BUSY" });
    expect(change).not.toHaveBeenCalled(); expect(f.close).not.toHaveBeenCalled();
    expect(f.store.releaseUserLifecycleLock).toHaveBeenCalledTimes(2);
  });

  it("keeps installation unchanged when a native process cannot close and releases failed installs", async () => {
    const f = fixture(); f.close.mockRejectedValueOnce(new Error("native turn still active")); const change = vi.fn();
    await expect(f.gate.change("user", "app", change)).rejects.toThrow("native turn still active");
    expect(change).not.toHaveBeenCalled();
    await expect(f.gate.change("user", "app", async () => { throw new Error("invalid resources"); })).rejects.toThrow("invalid resources");
    await f.gate.start("user", "app", async () => {});
  });

  it("uses the test-specific busy message when a native debug task has not finished stopping", async () => {
    const f = fixture(); f.close.mockRejectedValueOnce(new AppError("APPLICATION_RUNTIME_BUSY")); const change = vi.fn();
    await expect(f.gate.change("user", "preview", change, true)).rejects.toMatchObject({ code: "APPLICATION_DEVELOPMENT_TEST_BUSY" });
    expect(change).not.toHaveBeenCalled();
    await f.gate.start("user", "preview", async () => {});
  });
});

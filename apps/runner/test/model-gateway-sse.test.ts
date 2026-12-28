import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { writeResponseChunk } from "../src/model-gateway/sse.js";

type WriteCallback = (error?: Error | null) => void;

class ControlledResponse extends ServerResponse {
  flush: WriteCallback | undefined;
  readonly chunks: unknown[] = [];

  constructor(private readonly writableNow = false) {
    super(new IncomingMessage(new Socket()));
  }

  override write(chunk: unknown, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback): boolean {
    this.chunks.push(chunk);
    this.flush = typeof encoding === "function" ? encoding : callback;
    return this.writableNow;
  }
}

function expectDetached(response: ControlledResponse) {
  for (const event of ["drain", "close", "error"]) expect(response.listenerCount(event)).toBe(0);
}

describe("model gateway response flow control", () => {
  it("resumes when a queued HTTP chunk flushes without a socket drain", async () => {
    const response = new ControlledResponse();
    const chunk = "文字🚀".repeat(4_500);
    const result = writeResponseChunk(response, chunk).then(() => "flushed");
    expect(await Promise.race([result, setImmediate("pending")])).toBe("pending");
    response.flush?.();
    expect(await Promise.race([result, setImmediate("blocked")])).toBe("flushed");
    expect(response.chunks).toEqual([chunk]);
    expectDetached(response);
  });

  it("does not wait on an uncongested response", async () => {
    const response = new ControlledResponse(true);
    await writeResponseChunk(response, "first");
    expect(response.chunks).toEqual(["first"]);
    expectDetached(response);
  });

  it("unblocks on drain and ignores a late write callback", async () => {
    const response = new ControlledResponse();
    const pending = writeResponseChunk(response, "first");
    response.emit("drain");
    await pending;
    response.flush?.();
    expectDetached(response);
  });

  it.each(["close", "error", "write"])("fails a queued write on %s and removes listeners", async (cause) => {
    const response = new ControlledResponse();
    const pending = writeResponseChunk(response, new Uint8Array([1]));
    const error = new Error("disconnected");
    if (cause === "write") response.flush?.(error);
    else response.emit(cause, error);
    await expect(Promise.race([pending, setImmediate("blocked")])).rejects.toThrow("disconnected");
    expectDetached(response);
  });
});

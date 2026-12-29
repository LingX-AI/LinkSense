import { maxHarnessReasoningCharacters } from "@linksense/shared";
import { describe, expect, it } from "vitest";
import { HarnessTimeline, harnessPlan } from "../src/harness/timeline.js";

const context = { workspace: "/work/session" };

describe("Harness activity boundaries", () => {
  it("continues streaming after the first sentence and before punctuation with stable replay positions", () => {
    const chunks = ["先检查输入", "再确认每一个文件是否完整。", "随后核对生成的文档是否可以打开", "最后检查所有下载链接是否有效。"];
    const timeline = new HarnessTimeline("turn", context);
    const previews = chunks.map(chunk => timeline.append("reasoning", "id", chunk));
    expect(previews[0]).toMatchObject({ kind: "reasoning", streaming: true, item_id: "reasoning-1" });
    expect(previews.filter(Boolean).length).toBeGreaterThanOrEqual(3);
    const final = timeline.endReasoning();
    expect(final).toMatchObject({ text: chunks.join(""), streaming: false });
    const replay = new HarnessTimeline("turn", context);
    replay.append("reasoning", "id", chunks.join(""));
    expect(replay.endReasoning()).toEqual(final);
  });

  it("keeps the public summary separate from the opt-in text and redacts a fragmented credential throughout", () => {
    const timeline = new HarnessTimeline("turn", context);
    const events = [timeline.append("reasoning", "id", "Checking progress. ", true)];
    for (const piece of ["检查工具参数 --to", "ken=private", "-value 查看后续结果", "再确认生成文件并继续更新进度。"]) {
      events.push(timeline.append("reasoning", "id", piece));
    }
    const final = timeline.endReasoning();
    expect(final).toMatchObject({ summary: "Checking progress.", text: expect.stringContaining("检查工具参数") });
    expect(JSON.stringify([events, final])).not.toContain("private");
  });

  it("streams a complete thought before its end without leaking fragmented secrets or changing IDs on replay", () => {
    const collect = (parts: string[]) => {
      const timeline = new HarnessTimeline("turn", context);
      const events = parts.flatMap(delta => timeline.append("reasoning", "secret-provider-id", delta) ?? []);
      const end = timeline.endReasoning();
      expect(events.at(-1)).toMatchObject({
        kind: "reasoning", streaming: true, text: "Checking files.\nReview $WORKSPACE/example",
      });
      expect(end).toMatchObject({ kind: "reasoning", item_id: events[0]?.item_id });
      expect(JSON.stringify([events, end])).not.toMatch(/secret-provider-id|private-value|\/work\/session/u);
      return { events, end };
    };
    const parts = ["Checking files.", "\nReview /work/session/example --to", "ken=priv", "ate-value"];
    const streamed = collect(parts);
    const burst = collect([parts.join("")]);
    expect(streamed.events[0]).toMatchObject({ streaming: true, text: "Checking" });
    expect(streamed.events.at(-1)).toEqual(burst.events.at(-1));
    expect(streamed.end).toEqual(burst.end);
  });

  it("does not leave half of an emoji in a bounded reasoning snapshot", () => {
    const timeline = new HarnessTimeline("turn", context);
    const prefix = "测".repeat(maxHarnessReasoningCharacters - 1);
    timeline.append("reasoning", "0", prefix + "💡");
    const snapshot = timeline.endReasoning();
    expect(snapshot?.kind).toBe("reasoning");
    if (snapshot?.kind === "reasoning") {
      expect(snapshot.text.length).toBe(prefix.length);
      expect(snapshot.text.endsWith("测")).toBe(true);
    }
  });

  it("splits repeated provider IDs on a new step and keeps an authoritative correction intact", () => {
    const timeline = new HarnessTimeline("turn", context);
    timeline.append("text", "0", "I checked. ");
    expect(timeline.changes("text", "0")).toBe(false);
    timeline.finishStep();
    expect(timeline.changes("text", "0")).toBe(true);
    expect(timeline.boundary()).toMatchObject({ kind: "commentary", item_id: "turn", text: "I checked. " });
    timeline.append("text", "0", "Done");
    expect(timeline.itemId).not.toBe("turn");
    expect(timeline.finalAnswer("Done")).toBe("Done");
    expect(timeline.finalAnswer("I checked. Done")).toBe("Done");
    expect(timeline.finalAnswer("I checked. Revised")).toBe("I checked. Revised");
  });

  it("allows only recognized structured plan input and drops unsuccessful updates", () => {
    const plan = harnessPlan({ toolName: "update_plan", input: JSON.stringify({
      plan: [{step: "Read file", status: "in_progress", ignored: "private"}], secret: "private",
    }) }, context);
    expect(plan).toEqual([{step:"Read file", status:"inProgress"}]);
    expect(harnessPlan({toolName:"unknown",input:{plan}},context)).toBeUndefined();
    expect(harnessPlan({toolName:"TodoWrite",input:{todos:[{content:"",status:"unknown"}]}},context)).toBeUndefined();
    const timeline = new HarnessTimeline("turn", context);
    timeline.toolStarted("call", plan);
    expect(timeline.toolCompleted("call", "denied")).toBeUndefined();
    expect(timeline.toolCompleted("call", "completed")).toBeUndefined();
  });
});

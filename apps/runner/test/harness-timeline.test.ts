import { maxHarnessReasoningCharacters } from "@linksense/shared";
import { describe, expect, it } from "vitest";
import { HarnessTimeline, harnessPlan } from "../src/harness/timeline.js";

const context = { workspace: "/work/session" };

describe("Harness activity boundaries", () => {
  it("streams a complete thought before its end without leaking fragmented secrets or changing IDs on replay", () => {
    const collect = (parts: string[]) => {
      const timeline = new HarnessTimeline("turn", context);
      const events = parts.flatMap(delta => timeline.append("reasoning", "secret-provider-id", delta) ?? []);
      const end = timeline.endReasoning();
      expect(events).toMatchObject([{ kind: "reasoning", streaming: true, text: "Checking files." }]);
      expect(end).toMatchObject({ kind: "reasoning", item_id: events[0]?.item_id });
      expect(JSON.stringify([events, end])).not.toMatch(/secret-provider-id|private-value|\/work\/session/u);
      return [events, end];
    };
    const parts = ["Checking files.", "\nReview /work/session/example --to", "ken=priv", "ate-value"];
    expect(collect(parts)).toEqual(collect([parts.join("")]));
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

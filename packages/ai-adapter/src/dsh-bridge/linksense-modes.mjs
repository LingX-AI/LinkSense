// Run in the private ACP profile. The service is required by the transport, so
// it cannot accept a session before policy and native mode hooks are installed.
export const name = "linksense-modes";
export const inject = ["agents", "goals", "planMode", "tools", "fs", "workingDirectory", "systemPrompt"];

export async function apply(ctx, config) {
  const { plan, workspace, attachments, objective, desktopApproval } = JSON.parse(Buffer.from(config.settings, "base64url").toString());
  ctx.systemPrompt.section({
    name: "linksense:shell-guidance",
    order: ctx.systemPrompt.getSectionOrder("TOOL_BASH") + 1,
    text: [
      "Shell and development-server rules:",
      "- Start long-running servers with a recognized dev-server command (for example `npm run dev`, `pnpm dev`, `vite`, `uvicorn`, or `python -m http.server`). LinkSense detaches these commands as managed development servers.",
      "- Do not mix starting a background server (`command &`) with probing it (`sleep`, `curl`, `wget`) in one shell call. Start the server first, then probe it in a separate short command.",
      "- Always bound network probes with a timeout, for example `curl --max-time 5 --connect-timeout 3 -fsS http://127.0.0.1:3000`. Never run a command that can wait indefinitely.",
    ].join("\n"),
  });
  if (plan) {
    const root = await ctx.fs.resolve(workspace);
    const selected = new Set(await Promise.all(attachments.map(async (path) => (await ctx.fs.resolve(path)).targetKey)));
    ctx.on("tools/pre-execute", async (exec, next) => {
      if (exec.name !== "read") return next();
      if (exec.agent && typeof exec.arguments?.file_path === "string") {
        const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        const target = await ctx.fs.resolve(exec.arguments.file_path, { cwd, signal: exec.signal });
        if (ctx.fs.contains(root, target) || selected.has(target.targetKey)) return next();
      }
      return { kind: "deny", reason: "Read denied outside the workspace and selected attachments." };
    });
  }

  if (desktopApproval) {
    ctx.on("tools/pre-execute", async (exec, next) => {
      if (plan && exec.name === "read") return next();
      if (!plan && exec.agent) {
        const response = await fetch(desktopApproval.url, {
          method: "POST",
          headers: { authorization: `Bearer ${desktopApproval.token}`, "content-type": "application/json" },
          body: JSON.stringify({ toolCallId: exec.callId, toolName: exec.name, input: exec.arguments ?? {} }),
          signal: exec.signal,
          redirect: "error",
        }).catch(() => undefined);
        if (response?.status === 204) return next();
      }
      return { kind: "deny", reason: "Tool use was declined." };
    });
  }

  ctx.on("agent/created", ({ agent }) => {
    // Review is a LinkSense user action. A model call cannot authorize edits.
    agent.ctx.tools.restrict({ deny: new Set(["exit_plan_mode"]) });
    ctx.planMode.set(agent, plan);
    const current = ctx.goals.get(agent);
    if (current && (!objective || current.objective !== objective || current.phase === "complete")) {
      ctx.goals.clear(agent, current);
    }
    if (objective) {
      const saved = ctx.goals.get(agent);
      if (saved) ctx.goals.resume(agent, saved);
      else ctx.goals.create(agent, { objective });
    }
  });

  if (objective) await trackGoal(ctx);
  ctx.provide("linksenseModes", { ready: true });
}

// No goal-round-driver. LinkSense admits one round at a time after accounting
// for usage and checking durable pause, cancellation and budget state.
async function trackGoal(ctx) {
  // DSH starts a fresh process per turn. Only goal sessions need this parser.
  const { completedHarnessGoal } = await import("@linksense/shared");
  const turns = new WeakMap();
  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/start") turns.set(session, { text: "" });
    const turn = turns.get(session);
    if (!turn) return;
    if (event.type === "assistant/message") {
      turn.text = event.data.message.content.filter((part) => part.type === "text").map((part) => part.text).join("");
    }
    if (event.type === "turn/end") turn.reason = event.data.reason.kind;
  });

  // Append only outside session/event publication. Appending inside it is
  // reentrant and would invalidate the native session journal.
  ctx.on("agent/status", ({ agent, status }) => {
    const turn = turns.get(agent.session);
    if (status !== "idle" || !turn?.reason) return;
    turns.delete(agent.session);
    const goal = ctx.goals.get(agent);
    if (!goal) return;
    if (turn.reason === "interrupted" || turn.reason === "aborted") {
      ctx.goals.pause(agent, goal);
      return;
    }
    let outcome = "blocked";
    if (turn.reason === "completed" && turn.text.trim()) {
      try {
        outcome = completedHarnessGoal(turn.text).outcome;
      } catch {
        // Missing human-readable output cannot advance a goal.
      }
    }
    if (outcome === "complete") ctx.goals.complete(agent, goal);
    else if (outcome === "continue") ctx.goals.disarm(agent);
    else ctx.goals.block(agent, goal, { code: "needs-input", message: "Goal needs review before continuing." });
  });
}

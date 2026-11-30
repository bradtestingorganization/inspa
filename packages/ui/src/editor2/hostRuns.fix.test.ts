// E11 RN-10 and E04 FR-8, Simple (E14 SY-3 Runs row; Decisions › Reliability, "one automatic retry"): on a draft file
// a failed step is sent back to the agent once before the designer sees a failure. Since #443 the server does that
// (`POST /api/edit { oneFix: true }`): the host sends one edit, never a second, and reads `failure.triedFix`.
// Repo files keep Fix it as the designer's.
import { createSessionStore, fixPrompt, TRYING_FIX, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { asksOneFix, createRunsController, HELD_STEP_GONE, heldStepRefused } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];

type Step = { events?: EditStreamEvent[]; fail?: Error };

/** An api whose edits answer from `script`, one entry per call: the stream events it sends, then a throw or a landing. */
function fakeApi(script: Step[]) {
  const reqs: EditRequest[] = [];
  const api = {
    edit: async (req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
      reqs.push(req);
      const next = script[reqs.length - 1] ?? {};
      for (const e of next.events ?? []) opts?.onEvent?.(e);
      if (next.fail) throw next.fail;
      return {};
    },
  } as unknown as InspaApi;
  return { api, reqs };
}

const held = { approve: async () => undefined, reject: async () => undefined };

function controller(api: InspaApi, draftFile: boolean) {
  return createRunsController(api, createSessionStore(), undefined, held, undefined, undefined, () => draftFile);
}

/** Resolves once every run in `store` has ended (landed or failed). */
function settled(store: RunsStore): Promise<void> {
  const done = () => store.getState().runs.length > 0 && store.getState().runs.every((r) => r.state === "landed" || r.state === "failed");
  return new Promise((ok) => {
    if (done()) return ok();
    const off = store.subscribe(() => {
      if (!done()) return;
      off();
      ok();
    });
  });
}

const MSG = "TypeError: items is undefined\n    at InvoiceTable.tsx:42";
const broke = () => new ApiError(MSG, 500, "agent-failed", ["src/InvoiceTable.tsx"]);
/** The stream's last line for a step held back (core `EditFailureCard`). */
const errorEvent = (triedFix: boolean): EditStreamEvent =>
  ({
    type: "error",
    message: MSG,
    reason: "agent-failed",
    files: ["src/InvoiceTable.tsx"],
    failure: { step: 1, error: { message: MSG }, triedFix, choices: ["fix", "undo-step"], ref: "refs/inspa/held-steps/j1" },
  }) as EditStreamEvent;
const fixStatus: EditStreamEvent = { type: "agent-output", event: { type: "status", message: "The step failed. The agent tries one fix itself." } };

describe("a draft file's edit asks the server for the agent's one fix", () => {
  it("sends one edit with oneFix and the designer's own words; the fix lands on the same card, never announced as failed", async () => {
    const { api, reqs } = fakeApi([{ events: [fixStatus] }]);
    const c = controller(api, true);
    const said: string[] = [];
    const activity: Array<string | undefined> = [];
    c.store.subscribe((s) => {
      said.push(s.said.text);
      activity.push(s.runs[0]?.activity);
    });
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ prompt: "Make the table denser", oneFix: true });
    // The server's status line shows in the card's plain words while the agent fixes it.
    expect(activity).toContain(TRYING_FIX);
    const [run] = c.store.getState().runs;
    expect(run).toMatchObject({ prompt: "Make the table denser", state: "landed" });
    expect(run!.triedFix).toBeUndefined();
    expect(said.some((a) => a.includes("failed"))).toBe(false);
  });

  it("fails after the server's one fix: the card says it tried, from failure.triedFix, and the host sends no second edit", async () => {
    const { api, reqs } = fakeApi([{ events: [fixStatus, errorEvent(true)], fail: broke() }, {}]);
    const c = controller(api, true);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(reqs).toHaveLength(1);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed", triedFix: true, error: MSG, left: ["src/InvoiceTable.tsx"] });
  });

  it("a step that wrote nothing has no failure on its error: the server's fix line is how the card knows it tried", async () => {
    const plain = { type: "error", message: MSG, reason: "agent-failed", files: [] } as EditStreamEvent;
    const { api, reqs } = fakeApi([{ events: [fixStatus, plain], fail: new ApiError(MSG, 500, "agent-failed", []) }]);
    const c = controller(api, true);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(reqs).toHaveLength(1);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed", triedFix: true });
    expect(c.store.getState().runs[0]!.left).toBeUndefined();
  });

  it("a failure with no fix tried (the agent couldn't run) says nothing about a fix", async () => {
    const { api, reqs } = fakeApi([{ events: [errorEvent(false)], fail: broke() }]);
    const c = controller(api, true);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(reqs).toHaveLength(1);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed" });
    expect(c.store.getState().runs[0]!.triedFix).toBeUndefined();
  });

  it("Retry after the tried fix sends the designer's own prompt again, with oneFix, and clears the line", async () => {
    const { api, reqs } = fakeApi([{ events: [errorEvent(true)], fail: broke() }, {}]);
    const c = controller(api, true);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    c.commands.retry!(id);
    await settled(c.store);
    expect(reqs.map((r) => r.prompt)).toEqual(["Make the table denser", "Make the table denser"]);
    expect(reqs[1]!.oneFix).toBe(true);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "landed" });
    expect(c.store.getState().runs[0]!.triedFix).toBeUndefined();
  });

  it("a repo file sends no oneFix and fails at once: Fix it stays the designer's", async () => {
    const { api, reqs } = fakeApi([{ events: [errorEvent(false)], fail: broke() }]);
    const c = controller(api, false);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]!.oneFix).toBeUndefined();
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed" });
  });

  it("Fix it on a draft file's failed card is itself a fix: it asks for no one fix of its own", async () => {
    const { api, reqs } = fakeApi([{ events: [errorEvent(true)], fail: broke() }, { fail: broke() }]);
    const c = controller(api, true);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await settled(c.store);
    c.commands.fix!(id);
    await settled(c.store);
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.prompt).toBe(fixPrompt({ prompt: "Make the table denser", error: MSG }));
    expect(reqs[1]!.oneFix).toBeUndefined();
    expect(c.store.getState().runs.map((r) => r.state)).toEqual(["failed", "failed"]);
  });
});

describe("Fix it on a step the server held back starts from that step (#443)", () => {
  /** Stubs `fetch` for `/api/runs/resolve`: answers with `status`, records the bodies. */
  function stubResolve(status: number) {
    const bodies: unknown[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { ok: false, error: "That run has no failure card", reason: "not-failed" }), {
        status,
      });
    }) as typeof fetch;
    return { bodies, restore: () => void (globalThis.fetch = real) };
  }
  const heldError: EditStreamEvent = { ...errorEvent(false), jobId: "job-1" };
  /** Waits until the store has `n` runs, all ended. */
  const ended = (store: RunsStore, n: number) =>
    new Promise<void>((ok) => {
      const done = () => store.getState().runs.length === n && store.getState().runs.every((r) => r.state === "landed" || r.state === "failed");
      if (done()) return ok();
      const off = store.subscribe(() => {
        if (!done()) return;
        off();
        ok();
      });
    });

  it("the card says nothing is left over; Fix it picks fix on the server's card, then the fix edit starts from the held step", async () => {
    const r = stubResolve(200);
    try {
      const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }, {}]);
      const c = controller(api, false);
      const id = c.send({ prompt: "Make the table denser", selection: SEL });
      await settled(c.store);
      // The held step's files are back: nothing left to undo.
      expect(c.store.getState().runs[0]!.left).toBeUndefined();
      c.commands.fix!(id);
      await ended(c.store, 2);
      expect(r.bodies).toEqual([{ kind: "failure", runId: "job-1", choice: "fix" }]);
      expect(reqs[1]).toMatchObject({ prompt: fixPrompt({ prompt: "Make the table denser", error: MSG }), fromHeldStep: "job-1" });
      expect(c.store.getState().runs[1]).toMatchObject({ state: "landed" });
    } finally {
      r.restore();
    }
  });

  it("a fix the server won't start from the held step (409 not-fixed) says so; its Retry goes from the last good step", async () => {
    const r = stubResolve(200);
    try {
      const notFixed = new ApiError("Pick fix on that run's failure card first", 409, "not-fixed");
      const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }, { fail: notFixed }, {}]);
      const c = controller(api, false);
      const id = c.send({ prompt: "Make the table denser", selection: SEL });
      await settled(c.store);
      c.commands.fix!(id);
      await ended(c.store, 2);
      const fixRun = c.store.getState().runs[1]!;
      expect(fixRun).toMatchObject({ state: "failed", error: HELD_STEP_GONE });
      c.commands.retry!(fixRun.id);
      await ended(c.store, 2);
      expect(reqs).toHaveLength(3);
      expect(reqs[2]!.fromHeldStep).toBeUndefined();
    } finally {
      r.restore();
    }
  });

  it("a pick the server refuses (the card was pushed out) falls back to a fix from the last good step", async () => {
    const r = stubResolve(409);
    try {
      const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }, {}]);
      const c = controller(api, false);
      const id = c.send({ prompt: "Make the table denser", selection: SEL });
      await settled(c.store);
      c.commands.fix!(id);
      await ended(c.store, 2);
      expect(reqs[1]!.fromHeldStep).toBeUndefined();
      expect(reqs[1]!.prompt).toBe(fixPrompt({ prompt: "Make the table denser", error: MSG }));
    } finally {
      r.restore();
    }
  });

  it("heldStepRefused: only the server's two refusals of a held step", () => {
    expect(heldStepRefused(new ApiError("x", 409, "not-fixed"))).toBe(true);
    expect(heldStepRefused(new ApiError("x", 400, "invalid-request"))).toBe(true);
    // Streamed: a file changed since the step failed, or the held step moved the element (core's last line).
    expect(heldStepRefused(new ApiError("src/a.tsx changed since run r1 failed", 500, "invalid-request"))).toBe(true);
    expect(heldStepRefused(new ApiError("busy", 409, "busy"))).toBe(false);
    expect(heldStepRefused(broke())).toBe(false);
  });
});

describe("asksOneFix", () => {
  const p = { selection: SEL };
  it("only on a draft file", () => {
    expect(asksOneFix(true, p)).toBe(true);
    expect(asksOneFix(false, p)).toBe(false);
    expect(asksOneFix(true, undefined)).toBe(false);
  });
  it("not for a fix, ×3 or a plan", () => {
    expect(asksOneFix(true, { ...p, isFix: true })).toBe(false);
    expect(asksOneFix(true, { ...p, x3: true })).toBe(false);
    expect(asksOneFix(true, { ...p, plan: true })).toBe(false);
  });
});

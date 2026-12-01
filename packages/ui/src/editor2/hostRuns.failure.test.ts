// E11 RN-10 (#610, master doc › Canvas screens › E11 Runs, RN-10: "Fix it, Undo the step, or Retry from the last good
// step"): a step the server held back (#443, the edit stream's `error.failure`) takes one pick on the server's failure
// card through `POST /api/runs/resolve { kind: "failure" }`. Undo the step picks `undo-step` (the held step is dropped,
// the session stays on the last good step); Retry picks `retry-from-last-good` and runs the prompt again from it.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { createRunsController, FAILED_LEFT_UNDO } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const MSG = "TypeError: items is undefined";

type Step = { events?: EditStreamEvent[]; fail?: Error };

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

const heldApi = { approve: async () => undefined, reject: async () => undefined };
const controller = (api: InspaApi) => createRunsController(api, createSessionStore(), undefined, heldApi, undefined, undefined, () => false);

const broke = (files: string[] = ["src/InvoiceTable.tsx"]) => new ApiError(MSG, 500, "agent-failed", files);
/** The stream's last line for a step the server held back as job `job-1` (core `EditFailureCard`). */
const heldError = {
  type: "error",
  jobId: "job-1",
  message: MSG,
  reason: "agent-failed",
  files: ["src/InvoiceTable.tsx"],
  failure: {
    step: 1,
    error: { message: MSG },
    triedFix: false,
    choices: ["fix", "undo-step", "retry-from-last-good"],
    ref: "refs/inspa/held-steps/job-1",
  },
} as EditStreamEvent;
/** A failure the server could not hold back: the files the agent wrote are left. */
const plainError = { type: "error", message: MSG, reason: "agent-failed", files: ["src/InvoiceTable.tsx"] } as EditStreamEvent;

/** Resolves once `store` has `n` runs, all ended (landed or failed). */
function ended(store: RunsStore, n = 1): Promise<void> {
  const done = () => store.getState().runs.length === n && store.getState().runs.every((r) => r.state === "landed" || r.state === "failed");
  return new Promise((ok) => {
    if (done()) return ok();
    const off = store.subscribe(() => {
      if (!done()) return;
      off();
      ok();
    });
  });
}
/** Resolves once `pred` holds on the store. */
function until(store: RunsStore, pred: () => boolean): Promise<void> {
  return new Promise((ok) => {
    if (pred()) return ok();
    const off = store.subscribe(() => {
      if (!pred()) return;
      off();
      ok();
    });
  });
}

let bodies: unknown[] = [];
let status = 200;
const realFetch = globalThis.fetch;
beforeEach(() => {
  bodies = [];
  status = 200;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    bodies.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify(status === 200 ? { ok: true } : { ok: false, error: "That run has no failure card: nothing of it was held back.", reason: "not-failed" }),
      { status },
    );
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("RN-10 on a step the server held back", () => {
  it("the card offers Undo the step (held), with nothing left over", async () => {
    const { api } = fakeApi([{ events: [heldError], fail: broke() }]);
    const c = controller(api);
    c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed", held: true });
    expect(c.store.getState().runs[0]!.left).toBeUndefined();
  });

  it("Undo the step picks undo-step on the server's card, sends no edit, and the card goes", async () => {
    const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.undo!(id);
    await until(c.store, () => c.store.getState().runs.length === 0);
    expect(bodies).toEqual([{ url: "/api/runs/resolve", body: { kind: "failure", runId: "job-1", choice: "undo-step" } }]);
    expect(reqs).toHaveLength(1);
    expect(c.store.getState().said.text).toBe("Make the table denser: step undone");
  });

  it("an undo the server refuses keeps the card and says why", async () => {
    status = 409;
    const { api } = fakeApi([{ events: [heldError], fail: broke() }]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.undo!(id);
    await until(c.store, () => !!c.store.getState().runs[0]?.needsError);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed", needsError: "That run has no failure card: nothing of it was held back." });
  });

  it("Retry picks retry-from-last-good, then runs the prompt again from the last good step", async () => {
    const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }, {}]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.retry!(id);
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(bodies).toEqual([{ url: "/api/runs/resolve", body: { kind: "failure", runId: "job-1", choice: "retry-from-last-good" } }]);
    expect(reqs).toHaveLength(2);
    expect(reqs[1]).toMatchObject({ prompt: "Make the table denser" });
    expect(reqs[1]!.fromHeldStep).toBeUndefined();
    expect(c.store.getState().runs[0]!.held).toBeUndefined();
  });

  it("Retry goes on when the server refuses the pick (its card was pushed out)", async () => {
    status = 409;
    const { api, reqs } = fakeApi([{ events: [heldError], fail: broke() }, {}]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.retry!(id);
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(reqs).toHaveLength(2);
  });

  it("a retry that fails again without a hold no longer offers Undo the step", async () => {
    const { api } = fakeApi([{ events: [heldError], fail: broke() }, { fail: broke([]) }]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.retry!(id);
    await until(c.store, () => bodies.length === 1 && c.store.getState().runs[0]?.state === "failed" && !c.store.getState().runs[0]?.held);
    expect(c.store.getState().runs[0]!.held).toBeUndefined();
  });

  it("Fix it uses the card's one pick: the failed card no longer offers Undo the step", async () => {
    const { api } = fakeApi([{ events: [heldError], fail: broke() }, {}]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.fix!(id);
    await ended(c.store, 2);
    expect(c.store.getState().runs.find((r) => r.id === id)!.held).toBeUndefined();
    expect(bodies).toEqual([{ url: "/api/runs/resolve", body: { kind: "failure", runId: "job-1", choice: "fix" } }]);
  });
});

describe("RN-10 on a failure with nothing held back", () => {
  it("Retry sends the prompt again with no pick on the server", async () => {
    const { api, reqs } = fakeApi([{ events: [plainError], fail: broke() }, {}]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    c.commands.retry!(id);
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(bodies).toEqual([]);
    expect(reqs).toHaveLength(2);
  });

  it("Undo the step with files left says it can't be undone from here, and sends nothing", async () => {
    const { api, reqs } = fakeApi([{ events: [plainError], fail: broke() }]);
    const c = controller(api);
    const id = c.send({ prompt: "Make the table denser", selection: SEL });
    await ended(c.store);
    expect(c.store.getState().runs[0]).toMatchObject({ left: ["src/InvoiceTable.tsx"] });
    c.commands.undo!(id);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "failed", needsError: FAILED_LEFT_UNDO });
    expect(bodies).toEqual([]);
    expect(reqs).toHaveLength(1);
  });
});

// E11 RN-7 (#610, master doc › Canvas screens › E11 Runs, RN-7 Merge card: "Keep one, Combine (an agent merges them),
// or send it back. Never a silent overwrite."): a run that comes back from a question to an element changed under it
// gets a clash card (the edit stream's `merge` line). Every pick goes to `POST /api/runs/resolve { kind: "merge" }` and
// the server stops the run (it never goes on over the clash). Keep yours, Combine and Send back start it again from the
// element as it is now; Keep yours and Combine tell the agent what was picked, with both versions. Keep the other
// change ends it.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { clashNote, createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const PROMPT = "Bolder header";
const MERGE = {
  element: "<h1> in src/App.tsx",
  ours: { who: "your run", source: "<h1>Status</h1>" },
  theirs: { who: "the change on the page", source: "<h1>State</h1>" },
};
const mergeLine = { type: "merge", runId: "run-9", merge: MERGE } as EditStreamEvent;

let bodies: Array<{ url: string; body: unknown }> = [];
let status = 200;
/** Opens when the server is told the pick: the run on the server then stops. */
let resolved: () => void = () => undefined;
const realFetch = globalThis.fetch;
beforeEach(() => {
  bodies = [];
  status = 200;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    bodies.push({ url, body: JSON.parse(String(init?.body)) });
    if (status === 200) setTimeout(() => resolved(), 0);
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { ok: false, error: "That run has no clash to pick on." }), { status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The first edit clashes and waits for the pick, then stops as the server stops it; later edits land. */
function fakeApi() {
  const reqs: EditRequest[] = [];
  const api = {
    edit: async (req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
      reqs.push(req);
      if (reqs.length > 1) return {};
      const picked = new Promise<void>((ok) => (resolved = ok));
      opts?.onEvent?.(mergeLine);
      await picked;
      throw new ApiError("Stopped: this run starts again from the element as it is now.", 499, "cancelled");
    },
  } as unknown as InspaApi;
  return { api, reqs };
}

const heldApi = { approve: async () => undefined, reject: async () => undefined };
const controller = (api: InspaApi) => createRunsController(api, createSessionStore(), undefined, heldApi, undefined, undefined, () => false);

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
const settle = () => new Promise((ok) => setTimeout(ok, 20));

async function clashed() {
  const { api, reqs } = fakeApi();
  const c = controller(api);
  const id = c.send({ prompt: PROMPT, selection: SEL });
  await until(c.store, () => c.store.getState().runs[0]?.state === "conflict");
  expect(c.store.getState().runs[0]!.merge).toEqual(MERGE);
  return { c, id, reqs };
}

describe("RN-7 picks on the clash card", () => {
  it("Keep yours: the server is told keep-ours, and the run starts again with its change winning over the other", async () => {
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "keep-ours");
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(bodies).toEqual([{ url: "/api/runs/resolve", body: { kind: "merge", runId: "run-9", choice: "keep-ours" } }]);
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.prompt.startsWith(`${PROMPT}\n\n`)).toBe(true);
    expect(reqs[1]!.prompt).toContain("this change wins");
    expect(reqs[1]!.prompt).toContain(MERGE.ours.source);
    expect(reqs[1]!.prompt).toContain(MERGE.theirs.source);
    expect(c.store.getState().runs[0]!.merge).toBeUndefined();
    c.dispose();
  });

  it("Combine: the run starts again and the agent is asked to keep both changes", async () => {
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "combine");
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(bodies[0]!.body).toMatchObject({ choice: "combine" });
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.prompt).toContain("wants both");
    expect(reqs[1]!.prompt).toContain(MERGE.theirs.source);
    c.dispose();
  });

  it("Send back: the run starts again with the prompt as asked", async () => {
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "send-back");
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.prompt).toBe(PROMPT);
    c.dispose();
  });

  it("Keep the other change: the run ends and nothing is sent again", async () => {
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "keep-theirs");
    await until(c.store, () => !["conflict", "running"].includes(c.store.getState().runs[0]?.state ?? ""));
    await settle();
    expect(bodies[0]!.body).toMatchObject({ choice: "keep-theirs" });
    expect(reqs).toHaveLength(1);
    c.dispose();
  });

  it("the note goes with that start only: a later Resume sends the plain prompt", async () => {
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "keep-ours");
    await until(c.store, () => c.store.getState().runs[0]?.state === "landed");
    c.commands.resume!(c.store.getState().runs[0]!.id);
    await until(c.store, () => reqs.length === 3 && c.store.getState().runs[0]?.state === "landed");
    expect(reqs[2]!.prompt).toBe(PROMPT);
    c.dispose();
  });

  it("a pick the server refuses keeps the card, says why, and starts nothing", async () => {
    status = 409;
    const { c, id, reqs } = await clashed();
    c.commands.resolve!(id, "keep-ours");
    await until(c.store, () => !!c.store.getState().runs[0]?.needsError);
    await settle();
    expect(c.store.getState().runs[0]).toMatchObject({ state: "conflict", needsError: "That run has no clash to pick on." });
    expect(reqs).toHaveLength(1);
    // Picked again: the old reason goes at once, so the card opens again on the new answer even when it is the same.
    c.commands.resolve!(id, "combine");
    expect(c.store.getState().runs[0]!.needsError).toBeUndefined();
    await until(c.store, () => !!c.store.getState().runs[0]?.needsError);
    expect(bodies).toHaveLength(2);
    c.dispose();
  });
});

describe("clashNote", () => {
  it("has words only for Keep yours and Combine, and no git words", () => {
    expect(clashNote("send-back", MERGE)).toBeUndefined();
    expect(clashNote("keep-theirs", MERGE)).toBeUndefined();
    for (const c of ["keep-ours", "combine"] as const) expect(clashNote(c, MERGE)).not.toMatch(/\b(merge|branch|commit|rebase|diff)\b/i);
  });
});

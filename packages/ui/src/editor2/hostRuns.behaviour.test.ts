// CM-9 (master doc › Canvas screens › E10 Composer): a step that changes behaviour is flagged "Behaviour change" on its
// run in every mode. In Ask and Visual only it waits for Allow (RN-5) and keeps the flag once allowed; in Auto it lands,
// still flagged. The flag comes from the edit's `done.behaviourChange`.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditRequest, InspaApi } from "../api.js";
import { createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];

type Done = Record<string, unknown>;

/** An api whose one edit ends with `done`. The leash rides in the edit's body (CM-3e, #1019); `/api/controls` is never asked. */
function fakeApi(done: Done) {
  return {
    edit: async (_req: EditRequest, opts?: { onEvent?: (e: unknown) => void }) => {
      opts?.onEvent?.({ type: "done", jobId: "j1", files: ["src/App.tsx"], summary: "Sorted overdue first.", ...done });
      return {};
    },
  } as unknown as InspaApi;
}

/** Every `fetch` the runs make outside the api (held steps, controls): none may touch `/api/controls`. */
const fetched: Array<{ url: string; method: string }> = [];
const fetchNone = (async (input: RequestInfo | URL, init?: RequestInit) => {
  fetched.push({ url: String(input), method: init?.method ?? "GET" });
  return new Response("{}", { status: 404 });
}) as typeof fetch;
const controlsTouched = () => fetched.filter((f) => f.url.includes("/api/controls"));

/** Resolves once `pred` holds for the store's first run. */
function until(store: RunsStore, pred: (r: RunsStore extends { getState(): { runs: Array<infer R> } } ? R : never) => boolean): Promise<void> {
  return new Promise((ok) => {
    const check = () => {
      const r = store.getState().runs[0];
      return !!r && pred(r as never);
    };
    if (check()) return ok();
    const off = store.subscribe(() => {
      if (!check()) return;
      off();
      ok();
    });
  });
}

const realFetch = globalThis.fetch;
const withoutControls = async (f: () => Promise<void>) => {
  globalThis.fetch = fetchNone;
  try {
    await f();
  } finally {
    globalThis.fetch = realFetch;
  }
};

describe("CM-9: the Behaviour change flag on the run", () => {
  it("Auto: a behaviour change lands, still flagged", () =>
    withoutControls(async () => {
      const held = { approve: async () => undefined, reject: async () => undefined };
      const c = createRunsController(fakeApi({ behaviourChange: { reasons: [{ file: "src/App.tsx", why: "logic" }] } }), createSessionStore(), undefined, held);
      c.send({ prompt: "Sort overdue first", selection: SEL, mode: "auto" });
      await until(c.store, (r) => r.state === "landed");
      expect(c.store.getState().runs[0]).toMatchObject({ state: "landed", behaviour: true });
      expect(c.store.getState().runs[0]!.needs).toBeUndefined();
    }));

  it("a visual change lands with no flag", () =>
    withoutControls(async () => {
      const held = { approve: async () => undefined, reject: async () => undefined };
      const c = createRunsController(fakeApi({}), createSessionStore(), undefined, held);
      c.send({ prompt: "Make it denser", selection: SEL, mode: "auto" });
      await until(c.store, (r) => r.state === "landed");
      expect(c.store.getState().runs[0]!.behaviour).toBeUndefined();
    }));

  it("Visual only: held for Allow, flagged, and still flagged once allowed", () =>
    withoutControls(async () => {
      const approved: string[] = [];
      const held = { approve: async (id: string) => void approved.push(id), reject: async () => undefined };
      const c = createRunsController(
        fakeApi({
          behaviourChange: { reasons: [{ file: "src/App.tsx", why: "logic" }] },
          needsApproval: { id: "h1", ref: "refs/x", reasons: ["behaviour"] },
        }),
        createSessionStore(),
        undefined,
        held,
      );
      c.send({ prompt: "Sort overdue first", selection: SEL, mode: "visual" });
      await until(c.store, (r) => !!r.needs);
      expect(c.store.getState().runs[0]).toMatchObject({ behaviour: true, needs: { reasons: ["behaviour"] } });
      expect(c.store.getState().runs[0]!.state).not.toBe("landed");
      c.commands.approve!(c.store.getState().runs[0]!.id);
      await until(c.store, (r) => r.state === "landed");
      expect(approved).toEqual(["h1"]);
      expect(c.store.getState().runs[0]).toMatchObject({ state: "landed", behaviour: true });
    }));

  it("a held run read back after a reload keeps the flag once allowed, from its reasons", () =>
    withoutControls(async () => {
      const held = { approve: async () => undefined, reject: async () => undefined };
      const c = createRunsController(fakeApi({}), createSessionStore(), undefined, held);
      c.store.getState().add({
        id: "r1",
        prompt: "Sort overdue first",
        state: "running",
        by: "me",
        at: Date.now(),
        needs: { kind: "approval", id: "h2", reasons: ["behaviour"] },
      });
      c.commands.approve!("r1");
      await until(c.store, (r) => r.state === "landed");
      expect(c.store.getState().runs[0]).toMatchObject({ state: "landed", behaviour: true });
    }));
});

describe("CM-10 (#1700): the composer's waiting card", () => {
  it("a prompt that names the card takes it over in place: one card, same id, and it runs", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchNone;
    try {
      const c = createRunsController(fakeApi({}), createSessionStore());
      c.store.getState().add({ id: "run-wait-1", prompt: "Denser stat cards", state: "queued", by: "solo", at: 5, route: "/dashboard" });
      const id = c.send({ prompt: "Denser stat cards", selection: SEL, route: "/dashboard", runId: "run-wait-1" });
      expect(id).toBe("run-wait-1");
      expect(c.store.getState().runs).toHaveLength(1);
      expect(c.store.getState().runs[0]).toMatchObject({ id: "run-wait-1", prompt: "Denser stat cards", src: SEL!.src });
      await until(c.store, (r) => r.state === "landed");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("a waiting card ahead in the list doesn't hold up a queued prompt behind it", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchNone;
    try {
      const c = createRunsController(fakeApi({}), createSessionStore());
      c.store.getState().add({ id: "run-wait-1", prompt: "Still finding its page", state: "queued", by: "solo", at: 5 });
      const id = c.send({ prompt: "Sort overdue first", selection: SEL });
      await new Promise<void>((ok) => {
        const done = () => c.store.getState().runs.find((r) => r.id === id)?.state === "landed";
        if (done()) return ok();
        const off = c.store.subscribe(() => done() && (off(), ok()));
      });
      expect(c.store.getState().runs.find((r) => r.id === "run-wait-1")?.state).toBe("queued");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

// CM-3e (#1019, master doc › E10 Composer): the permission mode is the run's leash, sent as `mode` in the run's own
// request (#1009). The editor never writes `.inspa/controls.json` for a run (no `PUT /api/controls`, and no read of it
// to put back after), so two runs in flight with different modes each keep their own.
describe("CM-3e: the run's leash rides with its request", () => {
  const held = { approve: async () => undefined, reject: async () => undefined };
  beforeEach(() => {
    fetched.length = 0;
  });
  afterEach(() => {
    expect(controlsTouched()).toEqual([]);
  });

  it("an Auto run carries mode auto in its edit; a run with no mode sends none (the project's controls apply)", () =>
    withoutControls(async () => {
      const reqs: EditRequest[] = [];
      const api = {
        edit: async (req: EditRequest, opts?: { onEvent?: (e: unknown) => void }) => {
          reqs.push(req);
          opts?.onEvent?.({ type: "done", jobId: `j${reqs.length}`, files: ["src/App.tsx"], summary: "Done." });
          return {};
        },
      } as unknown as InspaApi;
      const c = createRunsController(api, createSessionStore(), undefined, held);
      c.send({ prompt: "Sort overdue first", selection: SEL, mode: "auto" });
      await until(c.store, (r) => r.state === "landed");
      expect(reqs).toHaveLength(1);
      expect(reqs[0]!.mode).toBe("auto");
      expect(c.store.getState().runs[0]!.leash).toBe("Auto");
      c.send({ prompt: "Make it denser", selection: SEL });
      await until(c.store, () => c.store.getState().runs.filter((r) => r.state === "landed").length === 2);
      expect(reqs).toHaveLength(2);
      expect(reqs[1]).not.toHaveProperty("mode");
    }));

  it("each mode goes as itself, and a Retry sends the run's leash again", () =>
    withoutControls(async () => {
      const reqs: EditRequest[] = [];
      let fail = true;
      const api = {
        edit: async (req: EditRequest, opts?: { onEvent?: (e: unknown) => void }) => {
          reqs.push(req);
          if (req.mode === "ask" && fail) {
            fail = false;
            throw new Error("the agent stopped");
          }
          opts?.onEvent?.({ type: "done", jobId: `j${reqs.length}`, files: ["src/App.tsx"], summary: "Done." });
          return {};
        },
      } as unknown as InspaApi;
      const c = createRunsController(api, createSessionStore(), undefined, held);
      const id = c.send({ prompt: "Tint the table", selection: SEL, mode: "ask" });
      const run = () => c.store.getState().runs.find((r) => r.id === id);
      await until(c.store, () => run()?.state === "failed");
      expect(run()!.leash).toBe("Ask before edits");
      c.commands.retry!(id);
      await until(c.store, () => run()?.state === "landed");
      c.send({ prompt: "Make it denser", selection: SEL, mode: "visual" });
      await until(c.store, () => c.store.getState().runs.filter((r) => r.state === "landed").length === 2);
      expect(reqs.map((r) => r.mode)).toEqual(["ask", "ask", "visual"]);
    }));

  it("two runs in flight with different modes each keep their own leash", () =>
    withoutControls(async () => {
      const reqs: EditRequest[] = [];
      let finishFirst: (() => void) | undefined;
      const api = {
        edit: (req: EditRequest, opts?: { onEvent?: (e: unknown) => void }) => {
          reqs.push(req);
          const done = () => opts?.onEvent?.({ type: "done", jobId: `j${reqs.indexOf(req) + 1}`, files: ["src/App.tsx"], summary: "Done." });
          if (reqs.length === 1) {
            // The Auto run asks the designer a question (RN-6): it waits, and the next run starts meanwhile.
            opts?.onEvent?.({ type: "question", runId: "r-auto", questionId: "q1", text: "Which column?" });
            return new Promise((ok) => {
              finishFirst = () => {
                done();
                ok({});
              };
            });
          }
          done();
          return Promise.resolve({});
        },
      } as unknown as InspaApi;
      const c = createRunsController(api, createSessionStore(), undefined, held);
      const a = c.send({ prompt: "Sort overdue first", selection: SEL, mode: "auto" });
      const runA = () => c.store.getState().runs.find((r) => r.id === a);
      await until(c.store, () => runA()?.state === "waiting");
      const b = c.send({ prompt: "Make it denser", selection: SEL, mode: "visual" });
      const runB = () => c.store.getState().runs.find((r) => r.id === b);
      await until(c.store, () => runB()?.state === "landed");
      expect(runA()!.state).toBe("waiting");
      finishFirst!();
      await until(c.store, () => runA()?.state === "landed");
      expect(reqs.map((r) => [r.prompt, r.mode])).toEqual([
        ["Sort overdue first", "auto"],
        ["Make it denser", "visual"],
      ]);
      expect(runA()!.leash).toBe("Auto");
      expect(runB()!.leash).toBe("Visual only");
    }));

  it("×3 sends the leash with the set (POST /api/variants { mode })", () =>
    withoutControls(async () => {
      const created: Array<Record<string, unknown>> = [];
      const variants = {
        create: async (req: Record<string, unknown>) => {
          created.push(req);
          throw new Error("no sandbox here");
        },
      };
      const api = { edit: async () => ({}) } as unknown as InspaApi;
      const c = createRunsController(api, createSessionStore(), undefined, held, undefined, variants as never);
      const id = c.send({ prompt: "Make the overdue rows louder", selection: SEL, x3: true, mode: "auto" });
      await until(c.store, () => c.store.getState().runs.find((r) => r.id === id)?.state === "failed");
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ n: 3, mode: "auto" });
    }));
});

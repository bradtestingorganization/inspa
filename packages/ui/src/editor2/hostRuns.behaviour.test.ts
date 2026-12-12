// CM-9 (master doc › Canvas screens › E10 Composer): a step that changes behaviour is flagged "Behaviour change" on its
// run in every mode. In Ask and Visual only it waits for Allow (RN-5) and keeps the flag once allowed; in Auto it lands,
// still flagged. The flag comes from the edit's `done.behaviourChange`.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, InspaApi } from "../api.js";
import { createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];

type Done = Record<string, unknown>;

/** An api whose one edit ends with `done`; no `/api/controls` (the leash changes nothing). */
function fakeApi(done: Done) {
  return {
    edit: async (_req: EditRequest, opts?: { onEvent?: (e: unknown) => void }) => {
      opts?.onEvent?.({ type: "done", jobId: "j1", files: ["src/App.tsx"], summary: "Sorted overdue first.", ...done });
      return {};
    },
  } as unknown as InspaApi;
}

const fetchNone = (async () => new Response("{}", { status: 404 })) as typeof fetch;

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

describe("CM-9: the Behaviour change flag on the run", () => {
  const realFetch = globalThis.fetch;
  const withoutControls = async (f: () => Promise<void>) => {
    globalThis.fetch = fetchNone;
    try {
      await f();
    } finally {
      globalThis.fetch = realFetch;
    }
  };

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

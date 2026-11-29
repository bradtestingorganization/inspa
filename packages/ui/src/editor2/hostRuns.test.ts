// The host's runs controller keeps the check pass the step landed with (RN-11, RN-12, #444) on the run's card.
import { createSessionStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditStreamEvent, InspaApi } from "../api.js";
import { createRunsController } from "./hostRuns.js";

const selection = { src: "src/App.tsx:3:5", component: "App", tag: "div", text: "" } as never;
const check = {
  result: { attempt: 1, passed: true, findings: [], rendered: false, score: { tokens: 3, components: 1, raw: 0, share: 1 }, durationMs: 12 },
  retried: false,
  marked: false,
};

function apiDone(done: Record<string, unknown>): InspaApi {
  return {
    getConfig: async () => ({}),
    edit: async (_req, opts) => {
      opts?.onEvent?.({ type: "done", jobId: "j", files: [], summary: "ok", durationMs: 1, ...done } as EditStreamEvent);
      return { ok: true };
    },
  } as InspaApi;
}

async function land(api: InspaApi) {
  const c = createRunsController(api, createSessionStore());
  c.send({ prompt: "tint the row", selection });
  await new Promise((r) => setTimeout(r, 0));
  return c.store.getState().runs[0]!;
}

describe("hostRuns check pass", () => {
  it("puts done's check on the landed card", async () => {
    const run = await land(apiDone({ check }));
    expect(run.state).toBe("landed");
    expect(run.check?.result.score.share).toBe(1);
  });
  it("draws nothing when the server ran no check, or sent a malformed one", async () => {
    expect((await land(apiDone({}))).check).toBeUndefined();
    expect((await land(apiDone({ check: { result: { passed: true } } }))).check).toBeUndefined();
  });
});

describe("hostRuns approval (RN-5)", () => {
  const needsApproval = { id: "j1", ref: "refs/inspa/runs/j1", reasons: ["behaviour"], maxFiles: 5 };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  function held(fail?: { reason: string }) {
    const calls: string[] = [];
    const api = {
      approve: async (id: string) => {
        calls.push(`approve:${id}`);
        if (fail) throw Object.assign(new Error("no"), fail);
      },
      reject: async (id: string) => {
        calls.push(`reject:${id}`);
        if (fail) throw Object.assign(new Error("no"), fail);
      },
    };
    return { api, calls };
  }

  async function hold(h: ReturnType<typeof held>) {
    const api = apiDone({ needsApproval, files: ["src/App.tsx"], summary: "Sort first.\n\nVisual only is on." });
    const c = createRunsController(api, createSessionStore(), undefined, h.api);
    c.send({ prompt: "sort fake:sort", selection });
    await tick();
    return c;
  }

  it("a held done needs you, with what would change, and is not landed", async () => {
    const c = await hold(held());
    const run = c.store.getState().runs[0]!;
    expect(run.state).toBe("running");
    expect(run.needs).toMatchObject({
      kind: "approval",
      id: "j1",
      reasons: ["behaviour"],
      files: ["src/App.tsx"],
      summary: "Sort first.\n\nVisual only is on.",
    });
    expect(c.store.getState().said.text).toBe("sort fake:sort needs you");
  });

  it("Allow approves the held id and lands the card", async () => {
    const h = held();
    const c = await hold(h);
    c.commands.approve!(c.store.getState().runs[0]!.id);
    await tick();
    expect(h.calls).toEqual(["approve:j1"]);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "landed", needs: undefined });
  });

  it("Skip rejects the held id and drops the card", async () => {
    const h = held();
    const c = await hold(h);
    c.commands.skip!(c.store.getState().runs[0]!.id);
    await tick();
    expect(h.calls).toEqual(["reject:j1"]);
    expect(c.store.getState().runs).toEqual([]);
  });

  it("a step the server already holds needs you on open, once, with no place to pin", async () => {
    const h = held();
    const list = async () => [
      { id: "j9", at: "2026-11-29T10:00:00.000Z", prompt: "sort earlier", reasons: ["behaviour"], files: ["src/A.tsx"], summary: "Sorts." },
      { id: "j9", at: "2026-11-29T10:00:00.000Z", prompt: "sort earlier", reasons: ["behaviour"], files: [] },
      { id: "bad", prompt: "no reasons", reasons: [] },
    ];
    const c = createRunsController(apiDone({}), createSessionStore(), undefined, { ...h.api, list });
    await tick();
    const runs = c.store.getState().runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]!.src).toBeUndefined();
    expect(runs[0]).toMatchObject({ prompt: "sort earlier", needs: { id: "j9", files: ["src/A.tsx"], summary: "Sorts." } });
    c.commands.approve!(runs[0]!.id);
    await tick();
    expect(h.calls).toEqual(["approve:j9"]);
  });

  it("a refused Allow keeps the card waiting and says why, with no git words", async () => {
    const c = await hold(held({ reason: "busy" }));
    c.commands.approve!(c.store.getState().runs[0]!.id);
    await tick();
    const run = c.store.getState().runs[0]!;
    expect(run.needs?.id).toBe("j1");
    expect(run.needsError).toBe("Another run is going. Try again when it lands.");
  });
});

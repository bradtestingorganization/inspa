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

describe("hostRuns context and route (#609)", () => {
  it("sends the context after the prompt and the route, while the card shows the prompt only", async () => {
    const reqs: Array<{ prompt: string; route?: string }> = [];
    const api = {
      getConfig: async () => ({}),
      edit: async (req: { prompt: string; route?: string }) => {
        reqs.push(req);
        return { ok: true };
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore());
    c.send({ prompt: "tint the row", selection, context: "Screen: Invoices (/invoices)", route: "/invoices" });
    await new Promise((r) => setTimeout(r, 0));
    expect(reqs).toEqual([expect.objectContaining({ prompt: "tint the row\n\nScreen: Invoices (/invoices)", route: "/invoices" })]);
    expect(c.store.getState().runs[0]!.prompt).toBe("tint the row");
  });
});

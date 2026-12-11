// DA-4: a sample-data run is a card in the tray (a run of kind data: no element, no screen), driven by what the daemon's
// status says; its Retry runs only the fixtures that didn't pass.
import { createSessionStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { DATA_RUN_EVENT, dataRunDetail, generateAsRun, type DataRunDetail } from "./hostDataGaps.js";
import { createRunsController } from "./hostRuns.js";

const held = { approve: async () => undefined, reject: async () => undefined };
const status = (run: unknown) => ({ run });
const failedRun = {
  runId: "data-1",
  state: "done",
  written: ["GET api.a"],
  failed: [{ key: "GET api.x", state: "data", errors: ["body[0].due missing"] }],
  skipped: [],
  label: "Generated sample data (1 fixture)",
  agent: "fake",
  step: 2,
  usage: { provider: "fake", costUsd: 0.04 },
};

describe("a sample-data run in the tray", () => {
  let c: ReturnType<typeof createRunsController> | undefined;
  afterEach(() => c?.dispose());

  it("reads the daemon's run as a card: label, agent, cost, step and the failure line", () => {
    expect(dataRunDetail({ ...failedRun })).toMatchObject({
      state: "failed",
      label: "Generated sample data (1 fixture)",
      agent: "fake",
      cost: 0.04,
      step: 2,
      failedKeys: ["GET api.x"],
    });
    expect(dataRunDetail({ ...failedRun })?.error).toBe("1 fixture didn't pass: GET api.x: body[0].due missing");
    expect(dataRunDetail({ runId: "r", state: "running", written: [], failed: [], skipped: [] })).toMatchObject({
      state: "running",
      label: "Generating sample data",
    });
    expect(dataRunDetail(null)).toBeNull();
  });

  it("follows the run: running, then landed; the chip's call resolves once it has ended", async () => {
    const got: DataRunDetail[] = [];
    const reads = [status({ runId: "data-1", state: "running", written: [], failed: [] }), status({ ...failedRun, failed: [], state: "done" })];
    const r = await generateAsRun(
      ["GET api.a"],
      async () => ({ status: 200, ok: true, json: { runId: "data-1" } }),
      async () => reads.shift(),
      0,
      (d) => got.push(d),
    );
    expect(r).toEqual({ ok: true });
    expect(got.map((d) => d.state)).toEqual(["running", "landed"]);
  });

  it("a run that didn't land is an error with the failures list", async () => {
    const r = await generateAsRun(
      ["GET api.x"],
      async () => ({ status: 200, ok: true, json: { runId: "data-1" } }),
      async () => status(failedRun),
      0,
      () => undefined,
    );
    expect(r).toEqual({ ok: false, reason: "error", message: "1 fixture didn't pass: GET api.x: body[0].due missing" });
  });

  it("the controller shows it as a card and Retry posts only the failed keys", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ runId: "data-2" }), { status: 200 });
      }
      return new Response(JSON.stringify(status({ ...failedRun, runId: "data-2", failed: [] })), { status: 200 });
    });
    c = createRunsController({} as unknown as InspaApi, createSessionStore(), undefined, held as never);
    window.dispatchEvent(new CustomEvent(DATA_RUN_EVENT, { detail: dataRunDetail({ ...failedRun }) }));
    const card = c.store.getState().runs[0]!;
    expect(card).toMatchObject({
      id: "data-1",
      prompt: "Generated sample data (1 fixture)",
      state: "failed",
      agent: "Fake agent",
      cost: 0.04,
      stepN: 2,
      error: expect.stringContaining("body[0].due missing"),
    });
    expect(card.src).toBeUndefined();
    expect(c.commands.canRetry?.("data-1")).toBe(true);
    c.commands.retry?.("data-1");
    await vi.waitFor(() => expect(posts).toEqual([{ endpoints: ["GET api.x"] }]));
    expect(c.store.getState().runs.some((x) => x.id === "data-1")).toBe(false);
    vi.unstubAllGlobals();
  });
});

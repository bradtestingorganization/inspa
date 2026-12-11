// #1134 (editor half of open runs, engine #1133): a prompt with nothing selected is sent with target kind `open` and no
// selection; the run's first step is the agent's plan, which the card shows and whose screens wear the aura; Retry sends
// it open again.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { createRunsController, openTarget } from "./hostRuns.js";

const PLAN: EditStreamEvent = {
  type: "plan",
  jobId: "j1",
  screens: ["/invoices"],
  items: [{ file: "src/pages/Invoices.tsx", screen: "/invoices", why: "the Invoices screen" }],
};

const held = { approve: async () => undefined, reject: async () => undefined };

function until(store: RunsStore, ok: () => boolean): Promise<void> {
  return new Promise((done) => {
    if (ok()) return done();
    const off = store.subscribe(() => {
      if (!ok()) return;
      off();
      done();
    });
  });
}

describe("open runs from the editor (#1134)", () => {
  it("sends target open with no selection, and the plan event becomes the run's plan", async () => {
    const reqs: EditRequest[] = [];
    const api = {
      edit: async (req: EditRequest, opts: { onEvent?: (e: EditStreamEvent) => void }) => {
        reqs.push(req);
        opts.onEvent?.({ type: "started", jobId: "j1" });
        opts.onEvent?.(PLAN);
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/dashboard", "/invoices"] } });
    const run = () => c.store.getState().runs.find((r) => r.id === id)!;
    expect(run().src).toBeUndefined();
    expect(run().scope).toBeUndefined();
    await until(c.store, () => run().state === "landed");
    expect(reqs[0]).not.toHaveProperty("selection");
    expect(reqs[0]!.target).toEqual({ kind: "open", visible: ["/dashboard", "/invoices"] });
    expect(run().planned).toEqual({ screens: ["/invoices"], items: PLAN.items });
  });

  it("Retry sends a failed open run open again", async () => {
    const reqs: EditRequest[] = [];
    let calls = 0;
    const api = {
      edit: async (req: EditRequest) => {
        reqs.push(req);
        if (++calls === 1) throw Object.assign(new Error("The agent stopped"), { reason: "agent-failed" });
        return {};
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "add a footer to every screen", target: { kind: "open" } });
    const run = () => c.store.getState().runs.find((r) => r.id === id);
    await until(c.store, () => run()?.state === "failed");
    c.commands.retry!(id);
    await until(c.store, () => c.store.getState().runs.some((r) => r.state === "landed"));
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.target).toEqual({ kind: "open" });
    expect(reqs[1]).not.toHaveProperty("selection");
  });

  it("openTarget keeps app routes only", () => {
    expect(openTarget({ visible: ["/a", "//evil.example/", "x", "/a"], focus: "/a" })).toEqual({ kind: "open", visible: ["/a"], focus: "/a" });
    expect(openTarget({ focus: "//evil.example/" })).toEqual({ kind: "open" });
  });
});

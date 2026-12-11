// E11 RN-3 Landing ("Hot reload; the change washes blue in place"): once the edit stream says the step's files are
// written (`files-changed`), the run is Landing while the server checks and records the step, until `done`. A failure
// also says files-changed, right before its `error` and with its files already put back: that run never goes Landing.
// A step held for approval is not landing once it waits on the designer.
import { createSessionStore, type RunState, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const tick = () => new Promise((ok) => setTimeout(ok, 5));

/** An api whose one edit sends `before`, waits a turn (the check pass), then sends `after` and lands or throws. */
function fakeApi(before: EditStreamEvent[], after: EditStreamEvent[], fail?: Error) {
  return {
    edit: async (_req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
      for (const e of before) opts?.onEvent?.(e);
      await tick();
      for (const e of after) opts?.onEvent?.(e);
      if (fail) throw fail;
      return {};
    },
  } as unknown as InspaApi;
}

const held = { approve: async () => undefined, reject: async () => undefined };
const files: EditStreamEvent = { type: "files-changed", jobId: "j1", files: ["src/InvoiceTable.tsx"] };

/** Every state the first run passed through, in order, without repeats. */
function states(store: RunsStore): RunState[] {
  const seen: RunState[] = [];
  store.subscribe((s) => {
    const st = s.runs[0]?.state;
    if (st && seen[seen.length - 1] !== st) seen.push(st);
  });
  return seen;
}

function until(store: RunsStore, ok: (s: RunState, needs: boolean) => boolean): Promise<void> {
  const done = () => {
    const r = store.getState().runs[0];
    return !!r && ok(r.state, !!r.needs);
  };
  return new Promise((resolve) => {
    if (done()) return resolve();
    const off = store.subscribe(() => {
      if (!done()) return;
      off();
      resolve();
    });
  });
}

describe("RN-3 Landing", () => {
  it("a step whose files are written is Landing until done, then Landed", async () => {
    const c = createRunsController(fakeApi([files], [{ type: "done", jobId: "j1", files: files.files }]), createSessionStore(), undefined, held);
    const seen = states(c.store);
    c.send({ prompt: "Overdue rows louder", selection: SEL });
    await until(c.store, (s) => s === "landed");
    expect(seen).toEqual(["queued", "running", "landing", "landed"]);
  });

  it("a failure's files-changed right before its error never shows Landing", async () => {
    const err = new ApiError("TypeError: items is undefined", 500, "agent-failed", ["src/InvoiceTable.tsx"]);
    const failing: EditStreamEvent = { type: "error", jobId: "j1", message: err.message, reason: "agent-failed", files: files.files };
    const c = createRunsController(fakeApi([], [files, failing], err), createSessionStore(), undefined, held);
    const seen = states(c.store);
    c.send({ prompt: "Overdue rows louder", selection: SEL });
    await until(c.store, (s) => s === "failed");
    await tick();
    expect(seen).toEqual(["queued", "running", "failed"]);
  });

  it("a step held for approval goes back from Landing to waiting on the designer", async () => {
    const done = { type: "done", jobId: "j1", files: files.files, needsApproval: { id: "h1", ref: "refs/x", reasons: ["behaviour"] } } as EditStreamEvent;
    const c = createRunsController(fakeApi([files], [done]), createSessionStore(), undefined, held);
    const seen = states(c.store);
    c.send({ prompt: "Sort overdue first", selection: SEL, mode: "visual" });
    await until(c.store, (_s, needs) => needs);
    expect(seen).toEqual(["queued", "running", "landing", "running"]);
    expect(c.store.getState().runs[0]).toMatchObject({ state: "running", needs: { reasons: ["behaviour"] } });
  });
});

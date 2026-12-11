// E11 Stop (RN-3 Stopped, SY-1 ⌘.): a stop pressed right after Send is never lost. The card goes running before the
// edit is posted (the host first reads the session's last step), and the server can only cancel an edit it has: a
// stop in that window sends nothing, and a stop after the post but before the server named the edit cancels it by
// the name it gets.
import { createSessionStore, type RunsStore } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { EditRequest, EditStreamEvent, InspaApi } from "../api.js";
import { ApiError } from "../api/http.js";
import { createRunsController } from "./hostRuns.js";

const SEL = { src: "src/App.tsx:3:5" } as EditRequest["selection"];
const held = { approve: async () => undefined, reject: async () => undefined };

function gate<T = void>() {
  let open!: (v: T) => void;
  const p = new Promise<T>((ok) => (open = ok));
  return { p, open };
}

/** Resolves once the first run has ended. */
function ended(store: RunsStore): Promise<string> {
  const end = () => {
    const s = store.getState().runs[0]?.state;
    return s === "landed" || s === "failed" || s === "stopped" ? s : null;
  };
  return new Promise((ok) => {
    const now = end();
    if (now) return ok(now);
    const off = store.subscribe(() => {
      const s = end();
      if (!s) return;
      off();
      ok(s);
    });
  });
}

describe("⌘. right after Send", () => {
  it("before the edit is posted: nothing is sent and the card is Stopped", async () => {
    const session = gate<{ steps: Array<{ n: number }> }>();
    const edits: EditRequest[] = [];
    const cancels: Array<string | undefined> = [];
    const api = {
      getSession: () => session.p,
      edit: async (req: EditRequest) => {
        edits.push(req);
        return {};
      },
      cancelEdit: async (id?: string) => void cancels.push(id),
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "Tighter table rows", selection: SEL });
    expect(c.store.getState().runs[0]?.state).toBe("running");
    c.commands.stop!([id]);
    session.open({ steps: [{ n: 1 }] });
    expect(await ended(c.store)).toBe("stopped");
    expect(edits).toHaveLength(0);
    c.dispose();
  });

  it("after the post, before the server named the edit: the edit is cancelled by its name once it arrives", async () => {
    const posted = gate();
    const go = gate();
    const cancels: Array<string | undefined> = [];
    let cancelled = false;
    const api = {
      getSession: async () => ({ steps: [] }),
      edit: async (_req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
        posted.open();
        await go.p;
        opts?.onEvent?.({ type: "started", jobId: "j-7" } as EditStreamEvent);
        await Promise.resolve();
        if (cancelled) throw new ApiError("cancelled", 499, "cancelled");
        return {};
      },
      cancelEdit: async (id?: string) => {
        cancels.push(id);
        if (id === "j-7") cancelled = true;
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "Tighter table rows", selection: SEL });
    await posted.p;
    c.commands.stop!([id]);
    go.open();
    expect(await ended(c.store)).toBe("stopped");
    // Never a cancel without a name: the server would stop its newest edit, which may be another run's.
    expect(cancels).toEqual(["j-7"]);
    c.dispose();
  });

  it("a run that is not stopped still lands and sends no cancel", async () => {
    const cancels: Array<string | undefined> = [];
    const api = {
      getSession: async () => ({ steps: [] }),
      edit: async (_req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
        opts?.onEvent?.({ type: "started", jobId: "j-8" } as EditStreamEvent);
        return {};
      },
      cancelEdit: async (id?: string) => void cancels.push(id),
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    c.send({ prompt: "Tighter table rows", selection: SEL });
    expect(await ended(c.store)).toBe("landed");
    expect(cancels).toEqual([]);
    c.dispose();
  });

  it("a run already named is cancelled by its name only", async () => {
    const go = gate();
    const named = gate();
    const cancels: Array<string | undefined> = [];
    let cancelled = false;
    const api = {
      getSession: async () => ({ steps: [] }),
      edit: async (_req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
        opts?.onEvent?.({ type: "started", jobId: "j-9" } as EditStreamEvent);
        named.open();
        await go.p;
        if (cancelled) throw new ApiError("cancelled", 499, "cancelled");
        return {};
      },
      cancelEdit: async (id?: string) => {
        cancels.push(id);
        if (id === "j-9") cancelled = true;
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "Tighter table rows", selection: SEL });
    await named.p;
    c.commands.stop!([id]);
    go.open();
    expect(await ended(c.store)).toBe("stopped");
    expect(cancels).toEqual(["j-9"]);
    c.dispose();
  });
});

// ×3 and Plan first have no edit on the server, so ⌘. must not post `/api/edit/cancel` for them (without a name it
// stops the server's newest edit: another run's). They end Stopped when their answer comes.
describe("⌘. on a run with no edit to cancel", () => {
  const quietApi = (cancels: Array<string | undefined>) =>
    ({
      getSession: async () => ({ steps: [] }),
      edit: async () => ({}),
      cancelEdit: async (id?: string) => void cancels.push(id),
    }) as unknown as InspaApi;
  type Variants = Parameters<typeof createRunsController>[5];

  it("×3: no cancel is sent, no options are drawn and the card is Stopped", async () => {
    const made = gate<never[]>();
    const asked = gate();
    const cancels: Array<string | undefined> = [];
    const variants = {
      create: async () => {
        asked.open();
        return made.p;
      },
    } as unknown as Variants;
    const c = createRunsController(quietApi(cancels), createSessionStore(), undefined, held, undefined, variants);
    const id = c.send({ prompt: "Three takes on the header", selection: SEL, x3: true });
    await asked.p;
    c.commands.stop!([id]);
    made.open([]);
    expect(await ended(c.store)).toBe("stopped");
    expect(c.store.getState().runs[0]?.options).toBeUndefined();
    expect(cancels).toEqual([]);
    c.dispose();
  });

  it("Plan first: no cancel is sent, the plan is dropped, and Resume plans again without being stopped at once", async () => {
    let plans = 0;
    const first = gate<{ steps: string[] }>();
    const asked = gate();
    const cancels: Array<string | undefined> = [];
    const variants = {
      planEdit: async () => {
        plans += 1;
        if (plans === 1) {
          asked.open();
          return first.p;
        }
        return { steps: ["Make the header quieter"] };
      },
    } as unknown as Variants;
    const c = createRunsController(quietApi(cancels), createSessionStore(), undefined, held, undefined, variants);
    const id = c.send({ prompt: "Quieter header", selection: SEL, plan: true });
    await asked.p;
    c.commands.stop!([id]);
    first.open({ steps: ["Make the header quieter"] });
    expect(await ended(c.store)).toBe("stopped");
    expect(c.store.getState().runs[0]?.plan).toBeUndefined();
    expect(cancels).toEqual([]);
    // Resume: the stop is not left behind, so it plans again and waits for Run plan (still going, not Stopped).
    c.commands.resume!(id);
    await expect.poll(() => c.store.getState().runs.find((r) => r.id === id)?.plan).toBeTruthy();
    expect(c.store.getState().runs.find((r) => r.id === id)?.state).toBe("running");
    expect(plans).toBe(2);
    c.dispose();
  });
});

describe("⌘. on a run waiting on its question (RN-6)", () => {
  it("ends it Stopped with no question left, so the line no longer says Needs you", async () => {
    const asked = gate();
    let cancelled!: () => void;
    const stop = new Promise<void>((ok) => (cancelled = ok));
    const cancels: Array<string | undefined> = [];
    const api = {
      getSession: async () => ({ steps: [] }),
      edit: async (_req: EditRequest, opts?: { onEvent?: (e: EditStreamEvent) => void }) => {
        opts?.onEvent?.({ type: "started", jobId: "j-9" } as EditStreamEvent);
        opts?.onEvent?.({
          type: "question",
          runId: "j-9",
          questionId: "q1",
          text: "Grey or blue?",
          quickAnswers: ["Grey", "Blue"],
        } as unknown as EditStreamEvent);
        asked.open();
        await stop;
        throw new ApiError("Cancelled from the Inspa UI", 499, "cancelled");
      },
      cancelEdit: async (id?: string) => {
        cancels.push(id);
        cancelled();
      },
    } as unknown as InspaApi;
    const c = createRunsController(api, createSessionStore(), undefined, held);
    const id = c.send({ prompt: "Quieter header", selection: SEL });
    await asked.p;
    expect(c.store.getState().runs[0]?.question?.id).toBe("q1");
    c.commands.stop!([id]);
    expect(await ended(c.store)).toBe("stopped");
    expect(cancels).toEqual(["j-9"]);
    expect(c.store.getState().runs[0]?.question).toBeUndefined();
    c.dispose();
  });
});

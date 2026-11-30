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
    expect(cancels).toEqual([undefined, "j-7"]);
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
});

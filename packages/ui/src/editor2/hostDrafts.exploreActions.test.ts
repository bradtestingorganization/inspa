// FR-19 (master doc › PF-Explore, E15; #446): throwing an explore draft away is one step and undoable, and Make it
// real says where the draft landed, or why it couldn't go onto a page and offers to keep it as a draft instead.
import { toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exploreOrigin, makeExploreDraftReal, offTokenNote, removeExploreDraft, throwAwayExploreSet } from "./hostDrafts.js";

type Answer = { status: number; body: Record<string, unknown> };

/** A fetch that answers from `script` in order and records each call. */
function stubFetch(script: Answer[]) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    calls.push({ method: init?.method ?? "GET", url, ...(body && Object.keys(body).length ? { body } : {}) });
    const a = script[calls.length - 1] ?? { status: 500, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const last = () => toasts.list()[toasts.list().length - 1];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const t of toasts.list()) toasts.dismiss(t.id);
});

describe("explore draft actions in editor 2 (FR-19)", () => {
  it("Throw away throws the draft away and its toast's Undo (10 s) brings it back (DX-6)", async () => {
    const calls = stubFetch([
      { status: 200, body: { ok: true, id: "plans-b", ids: ["plans-b"] } },
      { status: 200, body: { ok: true, drafts: [{ id: "plans-b" }] } },
    ]);
    const refresh = vi.fn();
    await removeExploreDraft("plans-b", refresh);
    expect(calls[0]).toEqual({ method: "DELETE", url: "/api/explore-drafts/plans-b" });
    expect(refresh).toHaveBeenCalledTimes(1);
    const t = last()!;
    expect(t.text).toBe("Threw away plans-b");
    toasts.undo(t.id);
    await flush();
    await flush();
    expect(calls[1]).toEqual({ method: "POST", url: "/api/explore-drafts/_restore", body: { ids: ["plans-b"] } });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(last()!.text).toBe("Brought back plans-b");
  });

  it("Throw away the set throws every take away in one call, and one Undo brings them all back (DX-6)", async () => {
    const calls = stubFetch([
      { status: 200, body: { ok: true, set: "plans", ids: ["plans-a", "plans-b", "plans-c"] } },
      { status: 200, body: { ok: true, drafts: [] } },
    ]);
    const refresh = vi.fn();
    await throwAwayExploreSet("plans", refresh);
    expect(calls[0]).toEqual({ method: "DELETE", url: "/api/explore-drafts?set=plans" });
    const t = last()!;
    expect(t.text).toBe("Threw away plans: 3 drafts");
    toasts.undo(t.id);
    await flush();
    await flush();
    expect(calls[1]).toEqual({ method: "POST", url: "/api/explore-drafts/_restore", body: { ids: ["plans-a", "plans-b", "plans-c"] } });
    expect(last()!.text).toBe("Brought back 3 drafts");
  });

  it("a refused Throw away says why and leaves the canvas as it was", async () => {
    stubFetch([{ status: 404, body: { ok: false, error: 'There is no explore draft "x" to throw away', reason: "not-found" } }]);
    const refresh = vi.fn();
    await removeExploreDraft("x", refresh);
    expect(refresh).not.toHaveBeenCalled();
    expect(last()!.text).toBe('Couldn\'t throw away x: There is no explore draft "x" to throw away');
    expect(last()!.undo).toBeUndefined();
  });

  it("Make it real puts it onto a page and says the route", async () => {
    const calls = stubFetch([{ status: 200, body: { ok: true, made: { id: "plans", to: "route", page: { file: "src/pages/Plans.tsx", route: "/plans" } } } }]);
    const refresh = vi.fn();
    await makeExploreDraftReal("plans", refresh);
    expect(calls[0]).toEqual({ method: "POST", url: "/api/explore-drafts/plans/make-real", body: { to: "route" } });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(last()!.text).toBe("Made plans real at /plans");
  });

  it("DX-10: Make it real says how many values it snapped onto tokens and names each one it left off-token", async () => {
    const offToken = {
      snapped: [
        { file: "A.tsx", line: 4, kind: "color", value: "#2c5aff", token: "--color-accent", distance: 0.7 },
        { file: "A.tsx", line: 6, kind: "spacing", value: "15px", token: "--space-4", distance: 1 },
      ],
      left: [{ file: "A.tsx", line: 9, kind: "color", value: "#e01e5a" }],
    };
    stubFetch([{ status: 200, body: { ok: true, made: { id: "plans", to: "route", page: { file: "src/pages/Plans.tsx", route: "/plans" }, offToken } } }]);
    await makeExploreDraftReal("plans", vi.fn());
    expect(last()!.text).toBe("Made plans real at /plans · 2 values snapped to tokens · 1 off-token value left: #e01e5a");
  });

  it("DX-10: a draft already on tokens says nothing more", async () => {
    stubFetch([{ status: 200, body: { ok: true, made: { id: "calm", to: "draft", name: "calm", offToken: { snapped: [], left: [] } } } }]);
    await makeExploreDraftReal("calm", vi.fn());
    expect(last()!.text).toBe("Made calm real as the draft calm");
  });

  it("SR-8: Make it a new screen names the draft's own route, so a draft made beside a screen doesn't go back onto it", async () => {
    const calls = stubFetch([
      { status: 200, body: { ok: true, made: { id: "invoices-b", to: "route", page: { file: "src/pages/InvoicesB.tsx", route: "/invoices-b" } } } },
    ]);
    const refresh = vi.fn();
    await makeExploreDraftReal("invoices-b", refresh, "new");
    expect(calls[0]).toEqual({ method: "POST", url: "/api/explore-drafts/invoices-b/make-real", body: { to: "route", route: "/invoices-b" } });
    expect(last()!.text).toBe("Made invoices-b real at /invoices-b");
  });

  it("when it can't go onto a page, the toast says why and Keep as a draft moves it into the project's drafts", async () => {
    const calls = stubFetch([
      {
        status: 400,
        body: { ok: false, reason: "invalid-request", error: 'Explore draft "calm" has more than its takes (notes.md); make it real as a draft instead' },
      },
      { status: 200, body: { ok: true, made: { id: "calm", to: "draft", name: "calm" } } },
    ]);
    const refresh = vi.fn();
    await makeExploreDraftReal("calm", refresh);
    expect(refresh).not.toHaveBeenCalled();
    const t = last()!;
    expect(t.text).toBe('Couldn\'t make calm real: Explore draft "calm" has more than its takes (notes.md)');
    expect(t.action?.label).toBe("Keep as a draft");
    toasts.act(t.id);
    await flush();
    await flush();
    expect(calls[1]).toEqual({ method: "POST", url: "/api/explore-drafts/calm/make-real", body: { to: "draft" } });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(last()!.text).toBe("Made calm real as the draft calm");
  });

  it("other refusals offer nothing they can't do", async () => {
    stubFetch([{ status: 500, body: { ok: false, reason: "explore-failed", error: "Something went wrong with explore drafts." } }]);
    await makeExploreDraftReal("calm", vi.fn());
    expect(last()!.text).toBe("Couldn't make calm real: Something went wrong with explore drafts");
    expect(last()!.action).toBeUndefined();
  });
});

describe("SR-8: the screen an explore draft was made beside", () => {
  const screens = [{ route: "/invoices", name: "Invoices" }];
  const seeded = (route: string, file: string) => `started from screen ${route} (${file}, version ${"a".repeat(64)})`;

  it("can replace the page it started from, named as its frame is", () => {
    const rec = { parent: { route: "/invoices", file: "src/pages/Invoices.tsx" }, intent: { references: [seeded("/invoices", "src/pages/Invoices.tsx")] } };
    expect(exploreOrigin(rec, screens)).toEqual({ route: "/invoices", name: "Invoices", page: true });
  });

  it("says why it can't when the screen had no page of its own (links-only router, placeholder screen)", () => {
    const rec = {
      parent: { route: "/ledger-entries" },
      intent: { references: ["screen /ledger-entries has no file to start from, so this started from a blank page"] },
    };
    expect(exploreOrigin(rec, screens)).toEqual({
      route: "/ledger-entries",
      name: "Ledger entries",
      page: false,
      why: "Ledger entries has no page of its own to replace, so this can only be a new screen",
    });
  });

  it("has none when it wasn't made beside a screen", () => {
    expect(exploreOrigin({ parent: null, intent: {} }, screens)).toBeUndefined();
  });
});

describe("offTokenNote (DX-10)", () => {
  it("is empty with no report, or nothing snapped and nothing left", () => {
    expect(offTokenNote(undefined)).toBe("");
    expect(offTokenNote({ snapped: [], left: [] })).toBe("");
  });

  it("counts one snapped value in the singular", () => {
    expect(offTokenNote({ snapped: [{ value: "15px", token: "--space-4" }] })).toBe(" · 1 value snapped to tokens");
  });

  it("names each value left once, the first three, then how many more", () => {
    const left = ["#e01e5a", "#e01e5a", "13px", "#00a86b", "7px", "#123456"].map((value) => ({ value }));
    expect(offTokenNote({ left })).toBe(" · 5 off-token values left: #e01e5a, 13px, #00a86b and 2 more");
  });
});

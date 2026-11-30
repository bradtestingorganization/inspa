// FR-19 (master doc › PF-Explore, E15; #446): throwing an explore draft away is one step and undoable, and Make it
// real says where the draft landed, or why it couldn't go onto a page and offers to keep it as a draft instead.
import { toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeExploreDraftReal, removeExploreDraft } from "./hostDrafts.js";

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
  it("Remove throws the draft away and its toast's Undo brings it back", async () => {
    const calls = stubFetch([
      { status: 200, body: { ok: true, id: "plans-b" } },
      { status: 200, body: { ok: true, draft: { id: "plans-b" } } },
    ]);
    const refresh = vi.fn();
    await removeExploreDraft("plans-b", refresh);
    expect(calls[0]).toEqual({ method: "DELETE", url: "/api/explore-drafts/plans-b" });
    expect(refresh).toHaveBeenCalledTimes(1);
    const t = last()!;
    expect(t.text).toBe("Removed plans-b");
    toasts.undo(t.id);
    await flush();
    await flush();
    expect(calls[1]).toEqual({ method: "POST", url: "/api/explore-drafts/plans-b/restore" });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(last()!.text).toBe("Brought back plans-b");
  });

  it("a refused Remove says why and leaves the canvas as it was", async () => {
    stubFetch([{ status: 404, body: { ok: false, error: 'There is no explore draft "x" to throw away', reason: "not-found" } }]);
    const refresh = vi.fn();
    await removeExploreDraft("x", refresh);
    expect(refresh).not.toHaveBeenCalled();
    expect(last()!.text).toBe('Couldn\'t remove x: There is no explore draft "x" to throw away');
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

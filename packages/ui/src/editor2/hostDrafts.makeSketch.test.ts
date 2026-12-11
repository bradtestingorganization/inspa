// Make this on a drawing (#1149, P0-12; master doc › PF-Explore "Sketch to lo-fi draft"): the host posts the marks with
// one take (and the screen's route as the parent when drawn over one), reloads and names the draft; a refusal shows the
// route's own sentence and changes nothing.
import { toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeSketchDraft } from "./hostDrafts.js";

type Answer = { status: number; body: Record<string, unknown> };

function stubFetch(answer: Answer) {
  const calls: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

const last = () => toasts.list()[toasts.list().length - 1];
const MARKS = [{ kind: "box" as const, x: 0, y: 0, w: 200, h: 80 }];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const t of toasts.list()) toasts.dismiss(t.id);
});

describe("makeSketchDraft (#1149)", () => {
  it("over a screen: one take, the route as parent; the canvas reloads and the toast names the draft", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-ab12", explore: [{ id: "invoices-ab12" }] } });
    const refresh = vi.fn();
    expect(await makeSketchDraft(MARKS, { name: "Invoices", route: "/invoices" }, refresh)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("/api/sketch-drafts");
    expect(calls[0]!.body).toMatchObject({ marks: MARKS, takes: 1, parent: { route: "/invoices" } });
    expect(String(calls[0]!.body.name)).toMatch(/^invoices-[a-z0-9]+$/);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(last()?.text).toBe("Made a lo-fi draft, invoices-ab12");
  });

  it("on the bare canvas: no parent", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "sketch-x" } });
    await makeSketchDraft(MARKS, { name: "sketch" }, vi.fn());
    expect(calls[0]!.body.parent).toBeUndefined();
  });

  it("a refusal shows the route's own sentence and nothing reloads", async () => {
    stubFetch({ status: 400, body: { ok: false, reason: "nothing-to-make", error: "Draw a box first: a sketch needs one to lay out." } });
    const refresh = vi.fn();
    expect(await makeSketchDraft([{ kind: "arrow", from: { x: 0, y: 0 }, to: { x: 9, y: 9 } }], { name: "sketch" }, refresh)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(last()?.text).toBe("Draw a box first: a sketch needs one to lay out");
  });
});

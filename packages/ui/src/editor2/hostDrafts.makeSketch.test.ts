// Make this on a drawing (#1149, P0-12; master doc › PF-Explore "Sketch to lo-fi draft"): the host posts the marks with
// one take (and the screen's route as the parent when drawn over one), reloads and names the draft; a refusal shows the
// route's own sentence and changes nothing.
import { type FramesStore, toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import { draftCommands, type MadeRealPlace, makeSketchDraft, pinnedStateOf } from "./hostDrafts.js";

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

  it("×3 (#1314): three takes, the route and its page file kept as the parent; the toast says there are three to pick from", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-cd34" } });
    const refresh = vi.fn();
    expect(await makeSketchDraft(MARKS, { name: "Invoices", route: "/invoices", file: "src/pages/InvoicesPage.tsx" }, refresh, 3)).toBe(true);
    expect(calls[0]!.body).toMatchObject({ marks: MARKS, takes: 3, parent: { route: "/invoices", file: "src/pages/InvoicesPage.tsx" } });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(last()?.text).toBe("Made 3 lo-fi drafts to pick from, invoices-cd34");
  });

  it("×3 on the bare canvas: three takes, no parent", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "sketch-x" } });
    await makeSketchDraft(MARKS, { name: "sketch" }, vi.fn(), 3);
    expect(calls[0]!.body.takes).toBe(3);
    expect(calls[0]!.body.parent).toBeUndefined();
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

describe("draftCommands().makeSketch (#1314)", () => {
  const facts = { getState: () => ({ frames: { s1: { kind: "route" } } }) } as unknown as FramesStore;
  const place = {
    doc: { getState: () => ({ frames: [{ id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null }] }) },
    appUrl: async () => null,
  } as unknown as MadeRealPlace;
  const api = {
    getRoutes: async () => ({ router: "react-router", routes: [{ path: "/invoices", page: { file: "src/pages/InvoicesPage.tsx", line: 4 } }] }),
  } as unknown as InspaApi;

  it("×3 over a screen: three takes, the screen's route and its page file as the parent, so each starts from its code", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-ef56" } });
    expect(await draftCommands(facts, vi.fn(), api, undefined, place).makeSketch!(MARKS, "s1", 3)).toBe(true);
    expect(calls[0]!.body).toMatchObject({ takes: 3, parent: { route: "/invoices", file: "src/pages/InvoicesPage.tsx" } });
  });

  it("one take over a screen: the route as parent, no page file (as before, #1149)", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-gh78" } });
    await draftCommands(facts, vi.fn(), api, undefined, place).makeSketch!(MARKS, "s1");
    expect(calls[0]!.body).toMatchObject({ takes: 1, parent: { route: "/invoices" } });
    expect((calls[0]!.body.parent as { file?: string }).file).toBeUndefined();
  });

  it("one take by default; on the bare canvas, no parent and no route lookup", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "sketch-x" } });
    const getRoutes = vi.fn();
    await draftCommands(facts, vi.fn(), { getRoutes } as unknown as InspaApi, undefined, place).makeSketch!(MARKS, null);
    expect(calls[0]!.body.takes).toBe(1);
    expect(calls[0]!.body.parent).toBeUndefined();
    expect(getRoutes).not.toHaveBeenCalled();
  });

  // #1366: a links-only router (the demo's hand-rolled one) names no page; every route's file is the link, in the Sidebar.
  const links = {
    getRoutes: async () => ({
      router: "links",
      routes: ["/invoices", "/customers"].map((path) => ({
        path,
        file: "src/layout/Sidebar.tsx",
        line: 9,
        source: "links",
      })),
    }),
  } as unknown as InspaApi;
  const two = {
    doc: {
      getState: () => ({
        frames: [
          {
            id: "s1",
            name: "Invoices",
            route: "/invoices",
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            src: null,
          },
          {
            id: "s2",
            name: "Customers",
            route: "/customers",
            x: 1400,
            y: 0,
            w: 1280,
            h: 800,
            src: null,
          },
        ],
      }),
    },
    appUrl: async () => null,
  } as unknown as MadeRealPlace;
  const both = {
    getState: () => ({
      frames: { s1: { kind: "route" }, s2: { kind: "route" } },
    }),
  } as unknown as FramesStore;
  const SRCS = {
    s1: [
      "src/App.tsx:20:5",
      "src/layout/Sidebar.tsx:12:7",
      "src/ui/StatusPill.tsx:4:3",
      "src/billing/InvoicesPage.tsx:30:5",
      "src/billing/InvoicesPage.tsx:41:9",
    ],
    s2: ["src/App.tsx:20:5", "src/layout/Sidebar.tsx:12:7", "src/customers/CustomersPage.tsx:8:5"],
  };

  it("×3 on a links-only router: the page the screen draws, named for it, past the shell (#1366)", async () => {
    const calls = stubFetch({
      status: 200,
      body: { ok: true, name: "invoices-ij90" },
    });
    await draftCommands(both, vi.fn(), links, undefined, two).makeSketch!(MARKS, "s1", 3, { srcs: SRCS });
    expect(calls[0]!.body).toMatchObject({
      takes: 3,
      parent: { route: "/invoices", file: "src/billing/InvoicesPage.tsx" },
    });
  });

  it("×3 on a links-only router with nothing the screen draws of its own: no file is made up, the route alone (#1366)", async () => {
    const calls = stubFetch({
      status: 200,
      body: { ok: true, name: "invoices-kl12" },
    });
    const shellOnly = {
      s1: ["src/App.tsx:20:5", "src/layout/Sidebar.tsx:12:7"],
      s2: SRCS.s2,
    };
    await draftCommands(both, vi.fn(), links, undefined, two).makeSketch!(MARKS, "s1", 3, { srcs: shellOnly });
    expect(calls[0]!.body.parent).toEqual({ route: "/invoices" });
  });

  it("×3 on a links-only router before the frame reported what it draws: the route alone (#1366)", async () => {
    const calls = stubFetch({
      status: 200,
      body: { ok: true, name: "invoices-mn34" },
    });
    await draftCommands(both, vi.fn(), links, undefined, two).makeSketch!(MARKS, "s1", 3);
    expect(calls[0]!.body.parent).toEqual({ route: "/invoices" });
  });

  it("discovery's page wins over what the frame draws (#1366)", async () => {
    const calls = stubFetch({
      status: 200,
      body: { ok: true, name: "invoices-op56" },
    });
    await draftCommands(facts, vi.fn(), api, undefined, place).makeSketch!(MARKS, "s1", 3, { srcs: SRCS });
    expect((calls[0]!.body.parent as { file?: string }).file).toBe("src/pages/InvoicesPage.tsx");
  });

  it("one take on a links-only router: the route alone, no lookup (#1149)", async () => {
    const calls = stubFetch({
      status: 200,
      body: { ok: true, name: "invoices-qr78" },
    });
    const getRoutes = vi.fn(links.getRoutes);
    await draftCommands(both, vi.fn(), { getRoutes } as unknown as InspaApi, undefined, two).makeSketch!(MARKS, "s1", 1, { srcs: SRCS });
    expect(calls[0]!.body.parent).toEqual({ route: "/invoices" });
    expect(getRoutes).not.toHaveBeenCalled();
  });
});

describe("Make this ×3 on a screen pinned to a state (DX-11, #1539)", () => {
  const states = [
    { id: "empty", label: "Empty", kind: "fixture" as const, count: 0 },
    { id: "pin-a1", label: "Menu open", kind: "pinned" as const, count: 0 },
  ];
  const factsIn = (current: string | null) =>
    ({ getState: () => ({ frames: { s1: { kind: "route", states, current } } }) }) as unknown as FramesStore;
  const place = {
    doc: { getState: () => ({ frames: [{ id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null }] }) },
    appUrl: async () => null,
  } as unknown as MadeRealPlace;
  const api = {
    getRoutes: async () => ({ router: "react-router", routes: [{ path: "/invoices", page: { file: "src/pages/InvoicesPage.tsx", line: 4 } }] }),
  } as unknown as InspaApi;

  it("pinned to Empty: the parent names the state and the set is named for it", async () => {
    const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-empty-ab12" } });
    await draftCommands(factsIn("empty"), vi.fn(), api, undefined, place).makeSketch!(MARKS, "s1", 3);
    expect(calls[0]!.body).toMatchObject({ takes: 3, parent: { route: "/invoices", file: "src/pages/InvoicesPage.tsx", state: "empty" } });
    expect(String(calls[0]!.body.name)).toMatch(/^invoices-empty-[a-z0-9]+$/);
  });

  it("on the live data or a pinned recipe (replayed clicks, not data): no state, the default is explored", async () => {
    for (const current of [null, "pin-a1"]) {
      const calls = stubFetch({ status: 200, body: { ok: true, name: "invoices-x" } });
      await draftCommands(factsIn(current), vi.fn(), api, undefined, place).makeSketch!(MARKS, "s1", 3);
      expect((calls[0]!.body.parent as { state?: string }).state).toBeUndefined();
    }
  });

  it("pinnedStateOf reads only fixture states", () => {
    expect(pinnedStateOf({ current: "empty", states })).toBe("empty");
    expect(pinnedStateOf({ current: "request-error", states: [] })).toBe("request-error");
    expect(pinnedStateOf({ current: "pin-a1", states })).toBeUndefined();
    expect(pinnedStateOf({ current: null, states })).toBeUndefined();
    expect(pinnedStateOf(undefined)).toBeUndefined();
  });
});

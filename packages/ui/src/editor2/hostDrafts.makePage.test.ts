// Screens are routes, SR-6 (#1386; master doc › PM-Specs-SR): Make it real on a new screen (a draft frame) asks the
// daemon for its page and route, then a live screen takes the draft's place; a refusal says the daemon's sentence.
import { describe, expect, it, vi } from "vitest";
import type { Frame, FrameFacts, FramesStore } from "@inspa/editor";
import type { WorkspaceDoc } from "../canvasModel.js";
import type { InspaApi } from "../api.js";
import type { MadeRealPlace } from "./hostDrafts.js";
import { announceAddedRoutes, PROMPT_EVENT, ROUTES_ADDED_EVENT } from "./hostRuns.js";
import { askAgentForPage, draftSlugOfFile, makeDraftReal, newScreenName, proposedRouteOf, withoutDraftScreen } from "./hostDrafts.js";

const at: Frame = { id: "bd:x1", name: "pricing", route: "", x: 1440, y: 0, w: 1280, h: 800, src: null, draft: true };
const mine: FrameFacts = {
  states: [],
  current: null,
  viewport: 1280,
  theme: "system",
  status: { kind: "live" },
  kind: "draft",
  file: "inspa/drafts/pricing/A.tsx",
};
const unused = {} as FramesStore;
const place = {} as MadeRealPlace;

describe("the new screen's page name, route and draft", () => {
  it("reads the draft from its file, and nothing from any other file", () => {
    expect(draftSlugOfFile("inspa/drafts/pricing/A.tsx")).toBe("pricing");
    expect(draftSlugOfFile("src/pages/Pricing.tsx")).toBeUndefined();
    expect(draftSlugOfFile(undefined)).toBeUndefined();
  });

  it("names the page from a blank draft's folder name, and keeps a name as it is", () => {
    expect(newScreenName("pricing")).toBe("Pricing");
    expect(newScreenName("team-plans")).toBe("Team plans");
    expect(newScreenName("Pricing")).toBe("Pricing");
  });
});

describe("withoutDraftScreen", () => {
  const ws: WorkspaceDoc = {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/__inspa/proto/plans", viewport: "custom", x: 0, y: 900, w: 640, h: 480 },
    ],
    blankDrafts: [{ id: "x1", draft: "pricing", x: 1440, y: 0, w: 1280, h: 800, items: [] }],
  } as WorkspaceDoc;

  it("drops a blank draft's entry, so the next refresh doesn't draw it beside its screen", () => {
    const next = withoutDraftScreen(ws, "bd:x1") as WorkspaceDoc & { blankDrafts?: unknown[] };
    expect(next.blankDrafts ?? []).toEqual([]);
    expect(next.screens).toEqual(ws.screens);
  });

  it("keeps a blank draft that has parts placed on it, so nothing placed is lost", () => {
    const item = { id: "i1", component: "Button", import: "src/Button.tsx", props: {}, x: 0, y: 0, w: 10, h: 10 };
    const full = { ...ws, blankDrafts: [{ ...ws.blankDrafts![0]!, items: [item] }] } as WorkspaceDoc;
    expect(withoutDraftScreen(full, "bd:x1")).toBe(full);
  });

  it("drops the layout screen that showed a one-take screen draft, and leaves others alone", () => {
    expect(withoutDraftScreen(ws, "s2").screens.map((s) => s.id)).toEqual(["s1"]);
    expect(withoutDraftScreen(ws, "s9")).toBe(ws);
  });
});

describe("makeDraftReal", () => {
  it("asks for the page with its name, its proposed route and its draft", async () => {
    const make = vi.fn(async () => ({
      ok: true as const,
      route: "/pricing",
      file: "src/pages/Pricing.tsx",
      component: "Pricing",
      files: [],
      message: "Made Pricing a page at /pricing",
    }));
    const refresh = vi.fn();
    const r = await makeDraftReal(undefined, unused, place, refresh, at, mine, make);
    expect(make).toHaveBeenCalledWith({ name: "Pricing", route: "/pricing", draft: "pricing" });
    expect(r.ok).toBe(true);
    expect(refresh).toHaveBeenCalled();
  });

  it("uses the route the designer gave in the header", async () => {
    const make = vi.fn(async () => ({ ok: false as const, error: "That route is taken", reason: "duplicate" }));
    const refresh = vi.fn();
    const r = await makeDraftReal(undefined, unused, place, refresh, at, { ...mine, route: "/plans" }, make);
    expect(make).toHaveBeenCalledWith({ name: "Pricing", route: "/plans", draft: "pricing" });
    expect(r).toMatchObject({ ok: false, reason: "duplicate" });
    // A refusal leaves the draft where it is.
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("proposedRouteOf", () => {
  it("proposes the route from a new screen's name", () => {
    expect(proposedRouteOf("bd:x9", "pricing")).toBe("/pricing");
    expect(proposedRouteOf("bd:x9", "Team plans")).toBe("/team-plans");
  });
});

describe("announceAddedRoutes (an open run that added pages)", () => {
  it("sends out the routes the run added, and nothing when it added none", async () => {
    const after = [
      { path: "/dashboard", source: "router" },
      { path: "/pricing", source: "router" },
      { path: "/x/:id", source: "router", dynamic: true },
    ];
    const api = { getRoutes: async () => ({ routes: after }) } as unknown as InspaApi;
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener(ROUTES_ADDED_EVENT, (e) => seen.push((e as CustomEvent).detail));
    expect(await announceAddedRoutes(api, [{ path: "/dashboard" }], [], target)).toEqual(["/pricing", "/x/:id"]);
    expect(seen).toEqual([{ routes: ["/pricing", "/x/:id"] }]);
    expect(await announceAddedRoutes(api, after, undefined, target)).toEqual([]);
    expect(seen).toHaveLength(1);
    // An app that switches its pages by hand lists no routes: the ones its agent planned count.
    expect(await announceAddedRoutes(api, after, ["/board", "*", "/board/:id"], target)).toEqual(["/board", "/board/:id"]);
  });
});

describe("askAgentForPage (no router inspa can read)", () => {
  it("sends one open run about the router and the new page", () => {
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener(PROMPT_EVENT, (e) => seen.push((e as CustomEvent).detail));
    askAgentForPage("Pricing", "/pricing", target);
    expect(seen).toEqual([expect.objectContaining({ target: { kind: "open" }, prompt: expect.stringContaining("Add a Pricing page at /pricing") })]);
    expect(JSON.stringify(seen)).not.toMatch(/\b(PR|branch|commit|merge|diff)\b/);
  });
});

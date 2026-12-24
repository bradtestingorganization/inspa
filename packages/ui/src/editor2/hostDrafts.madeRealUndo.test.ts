// SR-6 (#1517; master doc › Terms › Make it real, PM-Specs-SR): Undo of a Make it real on a new screen takes back the
// page and the route (the session step) and, here, the layout swap with it: the draft is back where the live screen
// was, and Redo makes it live again.
import { describe, expect, it, vi } from "vitest";
import { createDocStore, createFramesStore, type Frame, type FrameFacts } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import type { Screen, WorkspaceDoc } from "../canvasModel.js";
import { blankDraftsOf } from "../blankDraftModel.js";
import {
  draftOf,
  madeRealLive,
  madeRealSwaps,
  makeDraftReal,
  proposedRouteOf,
  reconcileMadeReal,
  withMadeRealRedone,
  withMadeRealUndone,
  type MadeRealSwap,
} from "./hostDrafts.js";

const DRAFT = { id: "p1", draft: "pricing", x: 1440, y: 0, w: 1280, h: 800, items: [] };
const PROJECTS: Screen = { id: "s1", route: "/projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 };
const LIVE: Screen = { id: "s2", route: "/pricing", viewport: "custom", x: 1440, y: 0, w: 1280, h: 800, label: "Pricing" };
const before = { schemaVersion: 2, screens: [PROJECTS], blankDrafts: [DRAFT] } as WorkspaceDoc;
const after = { schemaVersion: 2, screens: [PROJECTS, LIVE], blankDrafts: [] } as WorkspaceDoc;
const rec = (over: Partial<MadeRealSwap> = {}): MadeRealSwap => ({
  step: 3,
  file: "src/pages/Pricing.tsx",
  route: "/pricing",
  screen: LIVE,
  draftId: "bd:p1",
  draft: { kind: "blank", entry: DRAFT },
  live: true,
  ...over,
});

describe("draftOf", () => {
  it("is the blank draft's entry, the draft's screen, or nothing when the layout keeps it", () => {
    expect(draftOf(before, "bd:p1")).toEqual({ kind: "blank", entry: DRAFT });
    const item = { id: "i1", component: "Button", import: "src/Button.tsx", props: {}, x: 0, y: 0, w: 10, h: 10 };
    expect(draftOf({ ...before, blankDrafts: [{ ...DRAFT, items: [item] }] } as WorkspaceDoc, "bd:p1")).toBeNull();
    expect(draftOf(before, "s1")).toEqual({ kind: "screen", screen: PROJECTS });
    expect(draftOf(before, "s9")).toBeNull();
  });
});

describe("withMadeRealUndone / withMadeRealRedone", () => {
  it("takes the live screen out and puts the blank draft back at its x/y/w/h", () => {
    const undone = withMadeRealUndone(after, rec());
    expect(undone.screens).toEqual([PROJECTS]);
    expect(blankDraftsOf(undone)).toEqual([DRAFT]);
  });

  it("puts the draft where the live screen is now, when it was moved while live", () => {
    const moved = { ...after, screens: [PROJECTS, { ...LIVE, x: 3000, y: 200 }] } as WorkspaceDoc;
    expect(blankDraftsOf(withMadeRealUndone(moved, rec()))).toEqual([{ ...DRAFT, x: 3000, y: 200 }]);
  });

  it("brings a one-take draft's screen back, and only takes the live screen out when the layout kept the draft", () => {
    const proto: Screen = { id: "s5", route: "/__inspa/proto/plans", viewport: "custom", x: 1440, y: 0, w: 1280, h: 800 };
    expect(withMadeRealUndone(after, rec({ draftId: "s5", draft: { kind: "screen", screen: proto } })).screens).toEqual([PROJECTS, proto]);
    expect(withMadeRealUndone(after, rec({ draft: null })).screens).toEqual([PROJECTS]);
    expect(blankDraftsOf(withMadeRealUndone(after, rec({ draft: null })))).toEqual([]);
  });

  it("changes nothing when the live screen is gone already", () => {
    expect(withMadeRealUndone(before, rec())).toBe(before);
  });

  it("redo swaps the draft for the live screen again, with its own id, where the draft is", () => {
    const redone = withMadeRealRedone({ ...before, blankDrafts: [{ ...DRAFT, y: 50 }] } as WorkspaceDoc, rec());
    expect(redone.screens).toEqual([PROJECTS, { ...LIVE, y: 50 }]);
    expect(blankDraftsOf(redone)).toEqual([]);
    expect(withMadeRealRedone(after, rec())).toBe(after);
  });

  it("finishes the swap when the pages' own look at History changed the canvas first", () => {
    // Undo: /pricing is off the canvas already, the draft is not back yet.
    const gone = { ...after, screens: [PROJECTS] } as WorkspaceDoc;
    expect(blankDraftsOf(withMadeRealUndone(gone, rec()))).toEqual([DRAFT]);
    // Redo: /pricing is back already, somewhere else and with an id of its own, beside the draft.
    const beside = { ...before, screens: [PROJECTS, { ...LIVE, id: "s3", x: 2880 }] } as WorkspaceDoc;
    const redone = withMadeRealRedone(beside, rec());
    expect(redone.screens).toEqual([PROJECTS, { ...LIVE, id: "s3" }]);
    expect(blankDraftsOf(redone)).toEqual([]);
  });

  it("round-trips: undo then redo is the made-real layout", () => {
    const r = rec();
    const back = withMadeRealRedone(withMadeRealUndone(after, r), r);
    expect(back.screens).toEqual(after.screens);
    expect(blankDraftsOf(back)).toEqual([]);
  });
});

describe("madeRealLive", () => {
  const steps = [{ n: 1, files: ["a.ts"] }, { n: 2 }, { n: 3, files: ["src/pages/Pricing.tsx", "src/App.tsx"] }];
  it("follows History's position over the swap's own step", () => {
    expect(madeRealLive(rec(), 3, steps)).toBe(true);
    expect(madeRealLive(rec(), 2, steps)).toBe(false);
  });
  it("is out while a later step that is in the files reverted it (History's ⌘Z), and back when that Undo is undone", () => {
    const made = { n: 1, files: ["src/pages/Pricing.tsx"] };
    const r = rec({ step: 1 });
    expect(madeRealLive(r, 2, [made, { n: 2, reverts: [1] }])).toBe(false);
    expect(madeRealLive(r, 3, [made, { n: 2, reverts: [1] }, { n: 3, reverts: [2] }])).toBe(true);
    expect(madeRealLive(r, 4, [made, { n: 2, reverts: [1] }, { n: 3, reverts: [2] }, { n: 4, reverts: [3] }])).toBe(false);
    // A move back past the Undo step brings it back too.
    expect(madeRealLive(r, 1, [made, { n: 2, reverts: [1] }])).toBe(true);
  });
  it("is unknown while the session doesn't list the step, and false once another step took its number", () => {
    expect(madeRealLive(rec(), 3, steps.slice(0, 2))).toBeUndefined();
    expect(madeRealLive(rec(), 3, [...steps.slice(0, 2), { n: 3, files: ["src/Other.tsx"] }])).toBe(false);
  });
});

/** A daemon layout in memory, and the doc and facts stores as the editor host has them. */
function host(ws: WorkspaceDoc) {
  let file = ws;
  const api = {
    getWorkspace: vi.fn(async () => ({ workspace: file })),
    saveWorkspace: vi.fn(async (next: WorkspaceDoc) => (file = next)),
  } as unknown as InspaApi;
  const doc = createDocStore();
  const facts = createFramesStore();
  return { api, doc, facts, layout: () => file };
}

const projectsFrame: Frame = { id: "s1", name: "Projects", route: "/projects", x: 0, y: 0, w: 1280, h: 800, src: "http://app.test/projects" };
const routeFacts = { states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind: "route" } as FrameFacts;

describe("makeDraftReal then reconcileMadeReal (⌘Z and Redo in History)", () => {
  it("remembers the swap with make-page's step, and Undo puts the draft back while Redo makes it live again", async () => {
    const h = host(before);
    const draftFrame: Frame = { id: "bd:p1", name: "pricing", route: "", x: 1440, y: 0, w: 1280, h: 800, src: null, draft: true };
    h.doc.getState().mirror({ frames: [projectsFrame, draftFrame], loaded: true });
    const mine = { ...routeFacts, kind: "draft", file: "inspa/drafts/pricing/A.tsx" } as FrameFacts;
    h.facts.getState().mirror({ frames: { s1: routeFacts, "bd:p1": mine } });
    const make = vi.fn(async () => ({
      ok: true as const,
      route: "/pricing",
      file: "src/pages/Pricing.tsx",
      component: "Pricing",
      files: ["src/pages/Pricing.tsx", "src/App.tsx"],
      message: "Made Pricing a page at /pricing",
      step: 3,
    }));
    const appUrl = async () => "http://app.test/";
    await makeDraftReal(h.api, h.facts, { doc: h.doc, appUrl }, vi.fn(), draftFrame, mine, make);
    const live = h.layout().screens.find((s) => s.route === "/pricing")!;
    expect(live).toMatchObject({ x: 1440, y: 0, w: 1280, h: 800 });
    expect(madeRealSwaps().get(live.id)).toMatchObject({ step: 3, file: "src/pages/Pricing.tsx", draftId: "bd:p1", live: true });
    expect(h.doc.getState().frames.map((f) => f.id)).toEqual(["s1", live.id]);

    const steps = [{ n: 1 }, { n: 2 }, { n: 3, files: ["src/pages/Pricing.tsx", "src/App.tsx"] }];
    const refresh = vi.fn();
    // Still at the step: nothing changes.
    await reconcileMadeReal(h.api, h.doc, h.facts, { cur: 3, steps }, appUrl, refresh);
    expect(refresh).not.toHaveBeenCalled();

    // ⌘Z: the live frame goes at once and the draft is back in the layout at its place; the refresh draws it.
    await reconcileMadeReal(h.api, h.doc, h.facts, { cur: 2, steps }, appUrl, refresh);
    expect(h.layout().screens.map((s) => s.route)).toEqual(["/projects"]);
    expect(blankDraftsOf(h.layout())).toEqual([DRAFT]);
    expect(h.doc.getState().frames.map((f) => f.id)).toEqual(["s1"]);
    expect(h.facts.getState().frames[live.id]).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(proposedRouteOf("bd:p1", "pricing")).toBe("/pricing");

    // Redo: live again, with the same screen id, where the draft was.
    await reconcileMadeReal(h.api, h.doc, h.facts, { cur: 3, steps }, appUrl, refresh);
    expect(h.layout().screens).toEqual([PROJECTS, live]);
    expect(blankDraftsOf(h.layout())).toEqual([]);
    expect(h.doc.getState().frames.find((f) => f.id === live.id)).toMatchObject({ route: "/pricing", x: 1440 });
    expect(h.facts.getState().frames[live.id]).toMatchObject({ kind: "route" });
    expect(refresh).toHaveBeenCalledTimes(2);

    // Undo, then a new change takes step 3's number: the draft stays and the swap is forgotten.
    await reconcileMadeReal(h.api, h.doc, h.facts, { cur: 2, steps }, appUrl, refresh);
    await reconcileMadeReal(h.api, h.doc, h.facts, { cur: 3, steps: [{ n: 1 }, { n: 2 }, { n: 3, files: ["src/Other.tsx"] }] }, appUrl, refresh);
    expect(blankDraftsOf(h.layout())).toEqual([DRAFT]);
    expect(madeRealSwaps().has(live.id)).toBe(false);
  });

  it("remembers nothing when make-page made no step (no session)", async () => {
    const h = host(before);
    const draftFrame: Frame = { id: "bd:p1", name: "pricing", route: "", x: 1440, y: 0, w: 1280, h: 800, src: null, draft: true };
    h.doc.getState().mirror({ frames: [projectsFrame, draftFrame], loaded: true });
    const mine = { ...routeFacts, kind: "draft", file: "inspa/drafts/pricing/A.tsx" } as FrameFacts;
    const make = vi.fn(async () => ({ ok: true as const, route: "/pricing", file: "src/pages/Pricing.tsx", component: "Pricing", files: [], message: "Made" }));
    const had = madeRealSwaps().size;
    await makeDraftReal(h.api, h.facts, { doc: h.doc, appUrl: async () => null }, vi.fn(), draftFrame, mine, make);
    expect(madeRealSwaps().size).toBe(had);
  });
});

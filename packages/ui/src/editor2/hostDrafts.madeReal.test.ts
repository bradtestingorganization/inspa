// Make it real on the canvas (#560, FR-19; master doc › E04 FR-9, E15 FR-19): an explore draft made real into
// inspa/drafts/ lands as a Draft frame where the explore frame was, and onto a page as that page's frame.
import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import type { FrameFacts } from "@inspa/editor";
import { goneDrafts, madeRealRoute, readDrafts, restoredFacts, withDrafts, withLayoutFrame, withMadeReal } from "./hostDrafts.js";

const ws = (screens: WorkspaceDoc["screens"] = []): WorkspaceDoc => ({ schemaVersion: 2, screens });
const invoices = { id: "s1", route: "/invoices", viewport: "desktop" as const, x: 0, y: 0, w: 1280, h: 800 };
const at = { name: "plans", x: 0, y: 912, w: 640, h: 480 };

describe("madeRealRoute", () => {
  it("is the draft's proto route for Drafts, and the page's route for a page", () => {
    expect(madeRealRoute({ ok: true, made: { to: "draft", name: "plans-2", files: [] } })).toBe("/__inspa/proto/plans-2");
    expect(madeRealRoute({ ok: true, made: { to: "route", page: { file: "src/pages/Plans.tsx", route: "/plans" } } })).toBe("/plans");
  });

  it("is null for a reply that doesn't say where it went", () => {
    expect(madeRealRoute(null)).toBeNull();
    expect(madeRealRoute({ ok: true })).toBeNull();
    expect(madeRealRoute({ made: { to: "draft" } })).toBeNull();
    expect(madeRealRoute({ made: { to: "route", page: { route: "plans" } } })).toBeNull();
  });
});

describe("withMadeReal", () => {
  it("adds a screen at the explore frame's place, named as it was", () => {
    const r = withMadeReal(ws([invoices]), "/__inspa/proto/plans", at);
    expect(r.screen).toEqual({ id: "s2", route: "/__inspa/proto/plans", viewport: "custom", x: 0, y: 912, w: 640, h: 480, label: "plans" });
    expect(r.ws.screens.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("adds nothing when a screen already shows that route", () => {
    const before = ws([invoices, { ...invoices, id: "s2", route: "/plans" }]);
    const r = withMadeReal(before, "/plans", at);
    expect(r.screen).toBeNull();
    expect(r.ws).toBe(before);
  });
});

describe("withDrafts: a one-take screen draft is a Draft frame (FR-9)", () => {
  const frame = { id: "s2", name: "plans", route: "/__inspa/proto/plans", x: 0, y: 912, w: 640, h: 480, src: null };
  const proto = { slug: "plans", file: "inspa/drafts/plans/A.tsx", route: "/__inspa/proto/plans", takes: ["A"] };

  it("keeps its frame and says it is a draft of its file", () => {
    const d = withDrafts([frame], [proto], [], null);
    expect(d.frames).toEqual([frame]);
    expect(d.facts.s2).toMatchObject({ kind: "draft", file: "inspa/drafts/plans/A.tsx", viewport: 640 });
    expect(d.facts.s2?.take).toBeUndefined();
  });

  it("keeps the layout's theme and data state", () => {
    const known: Record<string, FrameFacts> = {
      s2: { states: [], current: "empty", viewport: 640, theme: "dark", status: { kind: "live" }, kind: "route" },
    };
    const d = withDrafts([frame], [proto], [], null, {}, [], [], false, known);
    expect(d.facts.s2).toMatchObject({ kind: "draft", file: "inspa/drafts/plans/A.tsx", theme: "dark", current: "empty" });
  });

  it("leaves a route frame alone", () => {
    const d = withDrafts([{ ...frame, id: "s1", route: "/invoices" }], [proto], [], null);
    expect(d.facts.s1).toBeUndefined();
  });
});

describe("restoredFacts", () => {
  const route: FrameFacts = { states: [], current: null, viewport: 640, theme: "dark", status: { kind: "live" }, kind: "route" };
  const draft: FrameFacts = { ...route, theme: "system", kind: "draft", file: "inspa/drafts/plans/A.tsx" };
  const explore: FrameFacts = { ...route, kind: "explore", file: "inspa/drafts/x/A.tsx" };

  it("is null when the drafts' facts are all there", () => {
    expect(restoredFacts({ s2: { ...route, kind: "draft", file: draft.file }, "explore:x": explore }, { s2: draft, "explore:x": explore })).toBeNull();
  });

  it("puts back a dropped one, and a Draft frame's kind and file over the layout's facts", () => {
    expect(restoredFacts({ s2: route }, { s2: draft, "explore:x": explore })).toEqual({
      s2: { ...route, kind: "draft", file: "inspa/drafts/plans/A.tsx" },
      "explore:x": explore,
    });
  });
});

describe("goneDrafts: a screen draft whose folder is gone (its Make it real undone) waits off the canvas", () => {
  const plans = { id: "s3", name: "plans", route: "/__inspa/proto/plans", x: 0, y: 0, w: 640, h: 480, src: null };
  const page = { ...plans, id: "s1", route: "/invoices" };

  it("names the frames of drafts that are no longer listed, never a route frame", () => {
    expect(goneDrafts([page, plans], [])).toEqual([plans]);
    expect(goneDrafts([page, plans], [{ slug: "plans", file: "inspa/drafts/plans/A.tsx", route: "/__inspa/proto/plans", takes: ["A"] }])).toEqual([]);
  });

  it("is only trusted when the prototypes were read", async () => {
    const empty = (async () => new Response("[]", { status: 404 })) as typeof fetch;
    expect((await readDrafts(async () => [], empty)).listed).toBe(true);
    expect((await readDrafts(() => Promise.reject(new Error("down")), empty)).listed).toBe(false);
    expect((await readDrafts(undefined, empty)).listed).toBe(false);
  });
});

describe("withLayoutFrame", () => {
  const f = (id: string) => ({ id, name: id, route: "/", x: 0, y: 0, w: 10, h: 10, src: null });
  it("swaps the explore frame for the new screen after the layout's frames, so no other frame moves", () => {
    const frames = [f("s1"), f("s2~take-A"), f("bd:x"), f("explore:plans"), f("explore:pricing")];
    expect(withLayoutFrame(frames, "explore:plans", f("s3")).map((x) => x.id)).toEqual(["s1", "s2~take-A", "s3", "bd:x", "explore:pricing"]);
  });
  it("appends when there are only layout frames", () => {
    expect(withLayoutFrame([f("s1")], "explore:gone", f("s2")).map((x) => x.id)).toEqual(["s1", "s2"]);
  });
});

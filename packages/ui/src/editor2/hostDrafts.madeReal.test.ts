// Make it real on the canvas (#560, FR-19; master doc › E04 FR-9, E15 FR-19): an explore draft made real into
// inspa/drafts/ lands as a Draft frame where the explore frame was, and onto a page as that page's frame.
import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { madeRealRoute, withDrafts, withMadeReal } from "./hostDrafts.js";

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

  it("leaves a route frame alone", () => {
    const d = withDrafts([{ ...frame, id: "s1", route: "/invoices" }], [proto], [], null);
    expect(d.facts.s1).toBeUndefined();
  });
});

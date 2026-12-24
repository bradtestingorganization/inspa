import { type FrameState, FrameStatesSchema, MAX_FRAME_STATES } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { fixturesStateKind, frameStatesFromFixtures } from "./frame-states.js";

const ok = (body: unknown) => ({ status: 200, body });
const click = { action: "click" as const, target: { selector: "[data-testid=new-invoice]", src: "src/pages/Invoices.tsx:42:7", text: "New" } };
const pinned = (id: string, base = "default"): FrameState => ({
  id,
  name: "New invoice modal",
  kind: "modal",
  source: { from: "pinned", base, recipe: { route: "/invoices", state: base, steps: [click] } },
});

describe("frame states (#314)", () => {
  it("reads a fixtures file's kind: error on any 4xx/5xx, empty when every body is empty, else data", () => {
    expect(fixturesStateKind([ok({ invoices: [{ id: 1 }] }), ok([])])).toBe("data");
    expect(fixturesStateKind([ok({ invoices: [], total: 0 }), ok([]), ok(null), ok({})])).toBe("empty");
    expect(fixturesStateKind([ok({ invoices: [{ id: 1 }] }), { status: 500, body: { error: "boom" } }])).toBe("error");
    expect(fixturesStateKind([{ status: 404, body: "" }])).toBe("error");
    // An object with no lists is data (`{ total: 0 }` says something), and no fixtures at all is empty.
    expect(fixturesStateKind([ok({ total: 0 })])).toBe("data");
    expect(fixturesStateKind([])).toBe("empty");
  });

  it("reports Data, Empty and Error from fixtures files, default first, each a valid report", () => {
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      files: [
        { name: "server-error", fixtures: [{ status: 503, body: "" }] },
        { name: "empty", fixtures: [ok({ invoices: [] })] },
        { name: "big-customer", fixtures: [ok({ invoices: [{ id: 1 }, { id: 2 }] })] },
        { name: "default", fixtures: [ok({ invoices: [{ id: 1 }] })] },
      ],
    });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states.map((s) => [s.id, s.name, s.kind])).toEqual([
      ["default", "Normal", "data"],
      ["big-customer", "Big customer", "data"],
      ["empty", "Empty", "empty"],
      ["server-error", "Server error", "error"],
    ]);
    expect(report.states[0]?.source).toEqual({ from: "fixtures", name: "default" });
    expect(report.current).toBe("default");
  });

  it("falls back to the live app as Data, adds the app's declared states, and keeps the current state", () => {
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      declared: { query: "state", values: ["empty", "error", "no-customers"] },
      current: "error",
    });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states.map((s) => [s.id, s.kind, s.source.from])).toEqual([
      ["live", "data", "live"],
      ["empty", "empty", "declared"],
      ["no-customers", "empty", "declared"],
      ["error", "error", "declared"],
    ]);
    expect(report.states[3]?.source).toEqual({ from: "declared", query: "state", value: "error" });
    expect(report.current).toBe("error");
    expect(frameStatesFromFixtures({ frameId: "s1", route: "/", current: "gone" }).current).toBe("live");
  });

  it("lists the held request states and the saved states under the editor's row ids (#1873)", () => {
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      declared: { query: "state", values: ["empty", "error", "Big.One"] },
      held: true,
      saved: [
        { id: "big-customer", label: "Big customer" },
        { id: "signed-out", label: "Signed out" },
      ],
    });
    expect(FrameStatesSchema.parse(report)).toEqual(report);
    expect(report.states.map((s) => [s.id, s.name, s.kind, s.source.from])).toEqual([
      ["live", "Normal", "data", "live"],
      ["big-one", "Big One", "data", "declared"],
      ["big-customer", "Big customer", "data", "fixtures"],
      ["signed-out", "Signed out", "data", "fixtures"],
      ["empty", "Empty", "empty", "declared"],
      ["loading", "Loading", "loading", "held"],
      ["error", "Error", "error", "declared"],
      ["request-error", "Request error", "error", "held"],
    ]);
    expect(report.states.find((s) => s.id === "request-error")?.source).toEqual({ from: "held", mode: "error" });
  });

  it("puts pinned modals and drawers last, and keeps one whose base state is gone as unreachable (missing-base)", () => {
    const drawer: FrameState = { ...pinned("pin-filters"), name: "Filters", kind: "drawer" };
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      files: [{ name: "default", fixtures: [ok({ invoices: [{ id: 1 }] })] }],
      pinned: [pinned("pin-new-invoice"), pinned("pin-orphan", "missing"), drawer],
      current: "pin-new-invoice",
    });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states.map((s) => [s.id, s.name, s.kind, s.reachable ?? true, s.reason ?? null])).toEqual([
      ["default", "Normal", "data", true, null],
      ["pin-new-invoice", "New invoice modal", "modal", true, null],
      ["pin-orphan", "New invoice modal", "modal", false, "missing-base"],
      ["pin-filters", "Filters", "drawer", true, null],
    ]);
    expect(report.current).toBe("pin-new-invoice");
  });

  it("keeps a pinned state whose replay failed as the overlay said, with its step", () => {
    const failed: FrameState = { ...pinned("pin-wizard"), reachable: false, reason: "unreachable", step: 2 };
    const report = frameStatesFromFixtures({ frameId: "s1", route: "/", files: [{ name: "default", fixtures: [ok([1])] }], pinned: [failed] });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states[1]).toMatchObject({ id: "pin-wizard", reachable: false, reason: "unreachable", step: 2 });
    // Its base gone too: missing-base wins, and the step goes with the old reason.
    const orphan = frameStatesFromFixtures({ frameId: "s1", route: "/", pinned: [failed] });
    expect(FrameStatesSchema.safeParse(orphan).success).toBe(true);
    expect(orphan.states[1]).toMatchObject({ reachable: false, reason: "missing-base" });
    expect(orphan.states[1]?.step).toBeUndefined();
  });

  it("reads Loading from a fixtures file's or declared value's name, between Empty and Error", () => {
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      files: [
        { name: "server-error", fixtures: [{ status: 500, body: "" }] },
        { name: "loading", fixtures: [ok({ invoices: [{ id: 1 }] })] },
        { name: "default", fixtures: [ok({ invoices: [{ id: 1 }] })] },
        { name: "no-invoices", fixtures: [ok({ invoices: [] })] },
      ],
      declared: { query: "state", values: ["pending"] },
    });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states.map((s) => [s.id, s.name, s.kind])).toEqual([
      ["default", "Normal", "data"],
      ["no-invoices", "No invoices", "empty"],
      ["loading", "Loading", "loading"],
      ["pending", "Pending", "loading"],
      ["server-error", "Server error", "error"],
    ]);
  });

  it("keeps at most MAX_FRAME_STATES and the first of a repeated id", () => {
    const files = Array.from({ length: 30 }, (_, i) => ({ name: `case-${i}`, fixtures: [ok([i])] }));
    const report = frameStatesFromFixtures({ frameId: "s1", route: "/", files: [...files, { name: "case-0", fixtures: [] }] });
    expect(report.states).toHaveLength(MAX_FRAME_STATES);
    expect(report.states.filter((s) => s.id === "case-0")).toHaveLength(1);
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
  });
});

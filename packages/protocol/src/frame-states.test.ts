import { describe, expect, it } from "vitest";
import {
  FRAME_STATE_COMMANDS,
  FRAME_STATE_KINDS,
  type FrameState,
  FrameStateSchema,
  FrameStatesSchema,
  fixturesStateKind,
  frameStatesFromFixtures,
  MAX_FRAME_STATES,
} from "./index.js";

const ok = (body: unknown) => ({ status: 200, body });
const anchor = { src: "src/pages/Invoices.tsx:42", component: "NewInvoiceButton", cssPath: null, text: "New" };
const root = { src: "src/components/InvoiceModal.tsx:8", component: "InvoiceModal", cssPath: null, text: null };
const pinned = (id: string, base = "default"): FrameState => ({
  id,
  name: "New invoice modal",
  kind: "modal",
  source: { from: "pinned", base, open: [{ action: "click", target: anchor }], root },
});

describe("frame states (#314)", () => {
  it("has the four kinds the header and the Screens filter use", () => {
    expect(FRAME_STATE_KINDS).toEqual(["data", "empty", "error", "modal"]);
  });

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
      ["default", "Data", "data"],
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

  it("puts pinned modals last as named states, and drops one whose base state is gone", () => {
    const report = frameStatesFromFixtures({
      frameId: "s1",
      route: "/invoices",
      files: [{ name: "default", fixtures: [ok({ invoices: [{ id: 1 }] })] }],
      pinned: [pinned("pin-new-invoice"), pinned("pin-orphan", "missing")],
      current: "pin-new-invoice",
    });
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
    expect(report.states.map((s) => [s.id, s.name, s.kind])).toEqual([
      ["default", "Data", "data"],
      ["pin-new-invoice", "New invoice modal", "modal"],
    ]);
    expect(report.current).toBe("pin-new-invoice");
  });

  it("keeps at most MAX_FRAME_STATES and the first of a repeated id", () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ name: `case-${i}`, fixtures: [ok([i])] }));
    const report = frameStatesFromFixtures({ frameId: "s1", route: "/", files: [...files, { name: "case-0", fixtures: [] }] });
    expect(report.states).toHaveLength(MAX_FRAME_STATES);
    expect(report.states.filter((s) => s.id === "case-0")).toHaveLength(1);
    expect(FrameStatesSchema.safeParse(report).success).toBe(true);
  });

  it("refuses a modal that is not pinned, a pinned state that is not a modal, and an anchor with nothing in it", () => {
    expect(FrameStateSchema.safeParse(pinned("pin-a")).success).toBe(true);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), kind: "data" }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ id: "m", name: "Modal", kind: "modal", source: { from: "live" } }).success).toBe(false);
    const blank = { src: null, component: null, cssPath: null, text: null };
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), source: { ...pinned("pin-a").source, root: blank } }).success).toBe(false);
    expect(FrameStateSchema.safeParse({ ...pinned("pin-a"), name: "two\nlines" }).success).toBe(false);
  });

  it("refuses a report with repeated ids, an unknown current, or a pinned state over a modal", () => {
    const data: FrameState = { id: "default", name: "Data", kind: "data", source: { from: "fixtures", name: "default" } };
    const base = { frameId: "s1", route: "/invoices", current: "default" };
    expect(FrameStatesSchema.safeParse({ ...base, states: [data] }).success).toBe(true);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, data] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data], current: "empty" }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [] }).success).toBe(false);
    expect(FrameStatesSchema.safeParse({ ...base, states: [data, pinned("pin-a"), pinned("pin-b", "pin-a")] }).success).toBe(false);
  });

  it("has the four commands, each answering with the frame's whole report", () => {
    expect(Object.keys(FRAME_STATE_COMMANDS)).toEqual(["frames.states", "frames.state.show", "frames.state.pin", "frames.state.unpin"]);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "empty" }).success).toBe(true);
    expect(FRAME_STATE_COMMANDS["frames.state.show"].request.safeParse({ frameId: "s1", stateId: "Empty State" }).success).toBe(false);
    const pin = { frameId: "s1", name: "Wizard step 3", base: "default", open: [{ action: "click", target: anchor }], root };
    expect(FRAME_STATE_COMMANDS["frames.state.pin"].request.safeParse(pin).success).toBe(true);
    expect(FRAME_STATE_COMMANDS["frames.state.pin"].request.safeParse({ ...pin, open: [] }).success).toBe(false);
    for (const c of Object.values(FRAME_STATE_COMMANDS)) expect(c.response).toBe(FrameStatesSchema);
  });
});

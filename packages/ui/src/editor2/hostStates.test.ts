import type { FrameFacts } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { pinsOf, srcFor, withDataState, withStates } from "./hostStates.js";

const ws = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800, dataState: "error" },
  ],
} as unknown as WorkspaceDoc;

const facts = (kind: FrameFacts["kind"]): FrameFacts => ({ states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind });

describe("hostStates (FR-3)", () => {
  it("saves a screen's data state, and the live data takes the field away", () => {
    expect(withDataState(ws, "s1", "empty")!.screens[0]).toMatchObject({ id: "s1", dataState: "empty" });
    expect(withDataState(ws, "s2", "")!.screens[1]).not.toHaveProperty("dataState");
    // The neighbour is untouched.
    expect(withDataState(ws, "s1", "empty")!.screens[1]).toBe(ws.screens[1]);
    expect(withDataState(ws, "nope", "empty")).toBeNull();
  });

  it("points a frame at a route on the origin it loads from", () => {
    expect(srcFor("http://127.0.0.1:5173/invoices", "/invoices?state=empty")).toBe("http://127.0.0.1:5173/invoices?state=empty");
    expect(srcFor(null, "/x")).toBeNull();
  });

  it("lists the app's states on route frames only, keeping unchanged frames' objects", () => {
    const frames = { s1: facts("route"), d1: facts("draft") };
    const out = withStates(frames, { query: "state", values: ["empty", "error"] });
    expect(out.s1!.states.map((s) => s.id)).toEqual(["", "empty", "error", "loading", "request-error"]);
    expect(out.d1).toBe(frames.d1);
    expect(withStates(out, { query: "state", values: ["empty", "error"] }).s1).toBe(out.s1);
  });

  it("lists a screen's pinned states after its fixtures, from its pinned frames (FR-3, FR-10)", () => {
    const recipe = { version: 1, steps: [] };
    const doc = [
      { id: "s1", name: "Invoices", route: "/invoices" },
      { id: "s1~state-empty", name: "Empty", route: "/invoices", stateOf: "s1" },
      { id: "s1~pin-pin-new-ab12cd", name: "Invoices · New invoice", route: "/invoices", stateOf: "s1", recipe },
      { id: "s2", name: "Customers", route: "/customers" },
    ];
    const pins = pinsOf(doc);
    expect(pins).toEqual({ s1: [{ id: "pin-new-ab12cd", label: "Invoices · New invoice", route: "/invoices", recipe }] });
    const frames = { s1: facts("route"), s2: facts("route"), "s1~pin-pin-new-ab12cd": facts("pinned") };
    const out = withStates(frames, { query: "state", values: ["empty"] }, pins);
    expect(out.s1!.states.map((s) => [s.id, s.kind])).toEqual([
      ["", "fixture"],
      ["empty", "fixture"],
      ["loading", "fixture"],
      ["request-error", "fixture"],
      ["pin-new-ab12cd", "pinned"],
    ]);
    // No thumbnail is made up for it (engine #440): the menu shows it loading.
    expect(out.s1!.states.at(-1)).not.toHaveProperty("thumbnail");
    // Its neighbour has no pins; the pinned frame lists none of its own.
    expect(out.s2!.states.some((s) => s.kind === "pinned")).toBe(false);
    expect(out["s1~pin-pin-new-ab12cd"]).toBe(frames["s1~pin-pin-new-ab12cd"]);
    // Unchanged pins keep the object; a removed pin drops its row.
    expect(withStates(out, { query: "state", values: ["empty"] }, pins).s1).toBe(out.s1);
    expect(withStates(out, { query: "state", values: ["empty"] }, {}).s1!.states.some((s) => s.kind === "pinned")).toBe(false);
  });
});

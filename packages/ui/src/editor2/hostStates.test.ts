import type { FrameFacts } from "@inspa/editor";
import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { srcFor, withDataState, withStates } from "./hostStates.js";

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
});

import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { frameStateId, runView } from "./checkView.js";

const frame = (id: string, route: string, extra: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  route,
  x: 0,
  y: 0,
  w: 1280,
  h: 800,
  src: `http://localhost:5173${route}`,
  ...extra,
});

const inv = frame("inv", "/invoices");
const row = [
  inv,
  frame("inv~state-empty", "/invoices", { stateOf: "inv", w: 390, h: 844 }),
  frame("inv~pin-new-invoice", "/invoices/new", { stateOf: "inv" }),
  frame("inv~state-error", "/invoices", { stateOf: "inv" }),
  frame("inv~state-loading", "/invoices", { stateOf: "inv" }),
];

describe("frameStateId", () => {
  it("reads a spread or pinned state from the frame's id; a screen's own frame shows none", () => {
    expect(frameStateId(row[1]!)).toBe("empty");
    expect(frameStateId(row[2]!)).toBe("pin-new-invoice");
    expect(frameStateId(inv)).toBeNull();
  });
  it("leaves out request holds and ids that aren't state ids", () => {
    expect(frameStateId(row[4]!)).toBeNull();
    expect(frameStateId({ id: "inv~state-request-error", stateOf: "inv" })).toBeNull();
    expect(frameStateId({ id: "inv~state-Bad Id", stateOf: "inv" })).toBeNull();
    expect(frameStateId({ id: "other", stateOf: "inv" })).toBeNull();
  });
});

describe("runView", () => {
  it("sends the frame's size and its states on the canvas, spread first, then pinned", () => {
    expect(runView(row, "inv")).toEqual({ width: 1280, height: 800, states: ["empty", "error", "pin-new-invoice"] });
  });
  it("a run on a state frame sends that state, its size, and the others without it", () => {
    expect(runView(row, "inv~state-empty")).toEqual({ width: 390, height: 844, state: "empty", states: ["error", "pin-new-invoice"] });
  });
  it("caps the other states at 4", () => {
    const many = [inv, ...["a", "b", "c", "d", "e", "f"].map((s) => frame(`inv~state-${s}`, "/invoices", { stateOf: "inv" }))];
    expect(runView(many, "inv")?.states).toEqual(["a", "b", "c", "d"]);
  });
  it("is undefined for an unknown frame or a size the server would drop", () => {
    expect(runView(row, "nope")).toBeUndefined();
    expect(runView(row, null)).toBeUndefined();
    expect(runView([frame("tiny", "/t", { w: 60, h: 800 })], "tiny")).toBeUndefined();
    expect(runView([frame("huge", "/h", { w: 1280, h: 5000 })], "huge")).toBeUndefined();
  });
  it("names the other screens the selected element's component is on, by route, without its own screen or states", () => {
    const frames = [
      ...row,
      frame("cus", "/customers"),
      frame("cus~state-empty", "/customers", { stateOf: "cus" }),
      frame("set", "/settings"),
      frame("pay", "/payments"),
      frame("rep", "/reports"),
      frame("draft", "", { draft: true }),
      frame("evil", "//evil.example"),
    ];
    const card = "src/StatCard.tsx:12:3";
    const srcs = Object.fromEntries(frames.map((f) => [f.id, f.id === "set" ? ["src/Other.tsx:1"] : [card]]));
    const v = runView(frames, "inv", "src/StatCard.tsx:12:3", srcs);
    expect(v?.usedOn).toEqual(["/customers", "/payments", "/reports"]);
    // A whole screen as the target (no element) names no Used on.
    expect(runView(frames, "inv", null, srcs)?.usedOn).toBeUndefined();
    // On one screen only: nothing to name.
    expect(runView(frames, "set", "src/Other.tsx:1", srcs)?.usedOn).toBeUndefined();
  });
});

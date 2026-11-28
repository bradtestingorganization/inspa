import { describe, expect, it } from "vitest";
import {
  clampOpacity,
  DEFAULT_OPACITY,
  type MockImage,
  type MockOverlays,
  mockBlockedReason,
  mockFileProblem,
  mockFor,
  newMock,
  nudge,
  nudgeDelta,
  offsetLabel,
  resetMock,
  routeKey,
  setMockFor,
  updateMock,
  withOpacity,
} from "./mockOverlayModel.js";

const IMG: MockImage = { src: "data:image/png;base64,AAAA", name: "home.png", from: "upload" };
const IMG2: MockImage = { src: "/api/replace-image/file?path=src/assets/settings.png", name: "settings.png", from: "repo" };

describe("per-route state", () => {
  it("keeps one mock per route, `/` when the route is unknown", () => {
    let all: MockOverlays = {};
    all = setMockFor(all, "/", newMock(IMG));
    all = setMockFor(all, "/settings", newMock(IMG2));
    expect(mockFor(all, "/")?.image.name).toBe("home.png");
    expect(mockFor(all, null)?.image.name).toBe("home.png");
    expect(mockFor(all, "/settings")?.image.name).toBe("settings.png");
    expect(mockFor(all, "/invoices/1")).toBeNull();
    expect(routeKey(undefined)).toBe("/");
    expect(routeKey("  ")).toBe("/");
  });

  it("forgets a route's mock with null and leaves the others", () => {
    let all: MockOverlays = setMockFor(setMockFor({}, "/", newMock(IMG)), "/settings", newMock(IMG2));
    all = setMockFor(all, "/", null);
    expect(mockFor(all, "/")).toBeNull();
    expect(mockFor(all, "/settings")).not.toBeNull();
  });

  it("updates only the current route, and only when it has a mock", () => {
    const all = setMockFor(setMockFor({}, "/", newMock(IMG)), "/settings", newMock(IMG2));
    const next = updateMock(all, "/settings", (s) => nudge(s, "ArrowRight", true));
    expect(mockFor(next, "/settings")).toMatchObject({ x: 10, y: 0 });
    expect(mockFor(next, "/")).toMatchObject({ x: 0, y: 0 });
    expect(updateMock(all, "/nowhere", (s) => nudge(s, "ArrowRight", false))).toBe(all);
  });

  it("a new mock starts at 50%, normal blend, no offset", () => {
    expect(newMock(IMG)).toEqual({ image: IMG, opacity: DEFAULT_OPACITY, difference: false, x: 0, y: 0 });
    expect(DEFAULT_OPACITY).toBe(50);
  });
});

describe("nudge", () => {
  it("moves 1px with arrows and 10px with Shift", () => {
    let s = newMock(IMG);
    s = nudge(s, "ArrowRight", false);
    s = nudge(s, "ArrowDown", true);
    s = nudge(s, "ArrowUp", false);
    expect(s).toMatchObject({ x: 1, y: 9 });
    s = nudge(s, "ArrowLeft", true);
    expect(s).toMatchObject({ x: -9, y: 9 });
    expect(offsetLabel(s)).toBe("x −9, y 9");
  });

  it("ignores other keys (same object back)", () => {
    const s = newMock(IMG);
    expect(nudge(s, "a", false)).toBe(s);
    expect(nudgeDelta("Enter", true)).toBeNull();
  });

  it("clamps how far the mock can go", () => {
    let s = { ...newMock(IMG), x: 3995 };
    s = nudge(s, "ArrowRight", true);
    expect(s.x).toBe(4000);
  });

  it("Reset puts back position, opacity and blend but keeps the image", () => {
    const s = { ...newMock(IMG), x: 12, y: -3, opacity: 80, difference: true };
    expect(resetMock(s)).toEqual(newMock(IMG));
  });
});

describe("opacity", () => {
  it("clamps to 0–100 and rounds; bad input is the default", () => {
    expect(clampOpacity(-5)).toBe(0);
    expect(clampOpacity(140)).toBe(100);
    expect(clampOpacity("72.4")).toBe(72);
    expect(clampOpacity("abc")).toBe(50);
    expect(clampOpacity(Number.NaN)).toBe(50);
    expect(withOpacity(newMock(IMG), 250).opacity).toBe(100);
  });
});

describe("blocked and files", () => {
  it("says why it can't be on with Breakpoints, Compare with main or a component view", () => {
    expect(mockBlockedReason({ breakpoints: false, compare: false, componentView: false })).toBeUndefined();
    expect(mockBlockedReason({ breakpoints: true, compare: false, componentView: false })).toMatch(/Breakpoints/);
    expect(mockBlockedReason({ breakpoints: false, compare: true, componentView: false })).toMatch(/comparing with main/);
    expect(mockBlockedReason({ breakpoints: false, compare: false, componentView: true })).toMatch(/Back to the app/);
  });

  it("takes images only, up to 20 MB", () => {
    expect(mockFileProblem({ type: "image/png", size: 1000 })).toBeNull();
    expect(mockFileProblem({ type: "application/pdf", size: 10, name: "mock.pdf" })).toMatch(/^mock\.pdf: pick a PNG/);
    expect(mockFileProblem({ type: "image/png", size: 30 * 1024 * 1024 })).toMatch(/at most 20 MB/);
  });
});

// @vitest-environment jsdom
// The landing wash (#289): which kit class the frame takes when the session moves, and that the box goes once.
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, SessionStep } from "../api/session.js";
import { LAND_MS, LandWash, landingKind, useLand } from "./LandWash.js";

const step = (n: number, at: string, extra: Partial<SessionStep> = {}): SessionStep => ({ n, kind: "prompt", at, ...extra });
const session = (cur: number, steps: SessionStep[], id = "s1"): SessionInfo => ({ id, name: "Design session", cur, steps: [step(0, "t0"), ...steps] });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("landingKind", () => {
  const one = session(1, [step(1, "t1")]);
  it("nothing on the first read, when cur stays, or on a switch to another session", () => {
    expect(landingKind(null, one)).toBeNull();
    expect(landingKind(undefined, one)).toBeNull();
    expect(landingKind(one, null)).toBeNull();
    expect(landingKind(one, session(1, [step(1, "t1")]))).toBeNull();
    expect(landingKind(session(0, []), session(1, [step(1, "t1")], "s2"))).toBeNull();
  });
  it("a new step lands", () => {
    expect(landingKind(session(0, []), one)).toBe("landed");
    expect(landingKind(one, session(2, [step(1, "t1"), step(2, "t2")]))).toBe("landed");
    // Another save and the agent's step in one read: what lands is the step at cur.
    expect(landingKind(session(0, []), session(2, [step(1, "t1", { kind: "manual" }), step(2, "t2")]))).toBe("landed");
  });
  it("Undo takes cur down; Redo brings back a step that was there", () => {
    const two = session(2, [step(1, "t1"), step(2, "t2")]);
    const undone = session(1, [step(1, "t1"), step(2, "t2")]);
    expect(landingKind(two, undone)).toBe("undone");
    expect(landingKind(undone, two)).toBe("undone");
  });
  it("a new step after an undo lands, even when it takes the undone step's number", () => {
    const undone = session(1, [step(1, "t1"), step(2, "t2")]);
    expect(landingKind(undone, session(2, [step(1, "t1"), step(2, "t3")]))).toBe("landed");
  });
  it("the first change makes the session: it lands when it was made after the editor opened", () => {
    const first = session(1, [step(1, "2026-11-29T10:00:00.000Z")]);
    expect(landingKind(null, first, Date.parse("2026-11-29T09:59:00.000Z"))).toBe("landed");
    expect(landingKind(null, first, Date.parse("2026-11-29T10:01:00.000Z"))).toBeNull();
    expect(landingKind(null, session(0, []), 0)).toBeNull();
  });
  it("a direct write applies at once: no wash", () => {
    expect(landingKind(session(0, []), session(1, [step(1, "t1", { kind: "text", direct: true })]))).toBeNull();
  });
});

describe("useLand", () => {
  it("bumps the key once per landing, undo or redo", () => {
    const { result, rerender } = renderHook(({ s }) => useLand(s), { initialProps: { s: session(0, []) as SessionInfo | null } });
    expect(result.current).toBeNull();
    rerender({ s: session(1, [step(1, "t1")]) });
    expect(result.current).toEqual({ key: 1, kind: "landed" });
    rerender({ s: session(1, [step(1, "t1")]) });
    expect(result.current).toEqual({ key: 1, kind: "landed" });
    rerender({ s: session(0, [step(1, "t1")]) });
    expect(result.current).toEqual({ key: 2, kind: "undone" });
  });
});

describe("LandWash", () => {
  it("draws the kit's .k-landed over the frame and takes it away on animationend", () => {
    const { getByTestId, queryByTestId } = render(<LandWash kind="landed" />);
    const box = getByTestId("land-wash");
    expect(box.className).toBe("k-landed");
    expect(box.getAttribute("data-kind")).toBe("landed");
    expect(box.style.inset).toMatch(/^0(px)?$/);
    fireEvent.animationEnd(box);
    expect(queryByTestId("land-wash")).toBeNull();
  });
  it("undo or redo: .k-undone, gone after --dur-3 when nothing animates (reduced motion)", () => {
    vi.useFakeTimers();
    const { getByTestId, queryByTestId } = render(<LandWash kind="undone" />);
    expect(getByTestId("land-wash").className).toBe("k-undone");
    act(() => vi.advanceTimersByTime(LAND_MS.undone - 1));
    expect(queryByTestId("land-wash")).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(queryByTestId("land-wash")).toBeNull();
  });
  it("a landing stays for --dur-settle", () => {
    vi.useFakeTimers();
    const { queryByTestId } = render(<LandWash kind="landed" />);
    act(() => vi.advanceTimersByTime(LAND_MS.landed - 1));
    expect(queryByTestId("land-wash")).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(queryByTestId("land-wash")).toBeNull();
  });
});

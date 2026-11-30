import { isFidelityShortcut } from "@inspa/kit/fidelity";
import { afterEach, describe, expect, it } from "vitest";
import { canvasFidelity, cycleFidelity, fidelityTarget, shownFidelity } from "./fidelity.js";

afterEach(() => canvasFidelity.getState().set("real"));

describe("shownFidelity: the frame's own level over the canvas's", () => {
  it("a frame with its own level shows it, whatever the canvas says", () => {
    expect(shownFidelity("mid", "lo-fi")).toBe("mid");
    expect(shownFidelity("real", "lo-fi")).toBe("real");
  });
  it("a frame without one shows the canvas's, else Real", () => {
    expect(shownFidelity(undefined, "lo-fi")).toBe("lo-fi");
    expect(shownFidelity(null, undefined)).toBe("real");
    expect(shownFidelity("sketchy", "nonsense")).toBe("real");
  });
});

describe("⇧F: the selected frame, else the canvas", () => {
  const own: Record<string, string | undefined> = { a: undefined, b: "mid" };
  const of = (id: string) => own[id];

  it("acts on the selection, else the one selected frame, else the canvas", () => {
    expect(fidelityTarget(["a", "b"], "a")).toEqual({ frames: ["a", "b"] });
    expect(fidelityTarget([], "a")).toEqual({ frames: ["a"] });
    expect(fidelityTarget([], null)).toEqual({ canvas: true });
  });

  it("a selected frame cycles from the level it shows: Real → Lo-fi → Mid → Real", () => {
    expect(cycleFidelity([], "a", of, "real")).toEqual({ frames: { a: "lo-fi" } });
    expect(cycleFidelity([], "a", () => "lo-fi", "real")).toEqual({ frames: { a: "mid" } });
    expect(cycleFidelity([], "a", () => "mid", "real")).toEqual({ frames: { a: "real" } });
    // Under a Lo-fi canvas a frame with no level of its own shows Lo-fi, so ⇧F takes it to Mid.
    expect(cycleFidelity([], "a", of, "lo-fi")).toEqual({ frames: { a: "mid" } });
    expect(cycleFidelity(["a", "b"], null, of, "real")).toEqual({ frames: { a: "lo-fi", b: "real" } });
  });

  it("with nothing selected the canvas cycles, and frames keep their own level", () => {
    expect(cycleFidelity([], null, of, "real")).toEqual({ canvas: "lo-fi" });
    expect(cycleFidelity([], null, of, "lo-fi")).toEqual({ canvas: "mid" });
    expect(cycleFidelity([], null, of, "mid")).toEqual({ canvas: "real" });
    expect(shownFidelity(of("b"), "lo-fi")).toBe("mid");
  });

  it("is ignored while typing", () => {
    const key = { key: "F", shiftKey: true, metaKey: false, ctrlKey: false, altKey: false };
    expect(isFidelityShortcut({ ...key, target: null })).toBe(true);
    // Node has no DOM here: stand-ins with what isFidelityShortcut reads.
    const el = (tagName: string, extra: object = {}) => ({ tagName, closest: () => null, ...extra }) as unknown as EventTarget;
    expect(isFidelityShortcut({ ...key, target: el("INPUT", { type: "text" }) })).toBe(false);
    expect(isFidelityShortcut({ ...key, target: el("TEXTAREA") })).toBe(false);
    expect(isFidelityShortcut({ ...key, target: el("DIV", { isContentEditable: true }) })).toBe(false);
    expect(isFidelityShortcut({ ...key, target: el("BUTTON") })).toBe(true);
    expect(isFidelityShortcut({ ...key, metaKey: true, target: null })).toBe(false);
  });
});

describe("the canvas level is a per-person store", () => {
  it("starts at Real and keeps only real levels", () => {
    expect(canvasFidelity.getState().level).toBe("real");
    canvasFidelity.getState().set("mid");
    expect(canvasFidelity.getState().level).toBe("mid");
    canvasFidelity.getState().set("bogus" as never);
    expect(canvasFidelity.getState().level).toBe("real");
  });
});

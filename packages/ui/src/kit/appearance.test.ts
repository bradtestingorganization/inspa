// Appearance (#216): the canvas tone, an alias that does nothing new since #596 (one light theme). It never touches
// <html data-canvas>, and still works when storage throws.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Appearance = typeof import("./appearance.js");

/** A fresh copy of the module, as after a page reload. */
async function load(): Promise<Appearance> {
  vi.resetModules();
  return import("./appearance.js");
}

const html = () => document.documentElement;

beforeEach(() => {
  localStorage.clear();
  html().removeAttribute("data-canvas");
  html().removeAttribute("data-theme");
});

/** jsdom's own localStorage, put back after a test replaces it. */
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  vi.unstubAllGlobals();
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  localStorage.clear();
  html().removeAttribute("data-canvas");
  html().removeAttribute("data-theme");
});

describe("canvas tone (#216), an alias that does nothing new since #596", () => {
  it("a stored tone from before is migrated and dropped at boot", async () => {
    localStorage.setItem("inspa:canvas-tone", "neutral");
    html().setAttribute("data-canvas", "neutral");
    const a = await load();
    expect(a.applyStoredAppearance()).toBe("light");
    expect(html().hasAttribute("data-canvas")).toBe(false);
    expect(localStorage.getItem("inspa:canvas-tone")).toBeNull();
    expect(localStorage.getItem("inspa:chrome-theme")).toBe("light");
  });
});

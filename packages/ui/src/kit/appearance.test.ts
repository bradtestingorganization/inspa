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
  it("is neutral and puts no attribute on <html>", async () => {
    const a = await load();
    expect(a.getCanvasTone()).toBe("neutral");
    a.applyStoredAppearance();
    expect(html().hasAttribute("data-canvas")).toBe(false);
  });

  it("setCanvasTone() changes neither <html> nor storage", async () => {
    const a = await load();
    a.setCanvasTone("neutral");
    a.setCanvasTone("warm");
    expect(html().hasAttribute("data-canvas")).toBe(false);
    expect(html().hasAttribute("data-theme")).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it("a stored tone from before is migrated and dropped at boot", async () => {
    localStorage.setItem("inspa:canvas-tone", "neutral");
    html().setAttribute("data-canvas", "neutral");
    const a = await load();
    expect(a.applyStoredAppearance()).toBe("light");
    expect(html().hasAttribute("data-canvas")).toBe(false);
    expect(localStorage.getItem("inspa:canvas-tone")).toBeNull();
    expect(localStorage.getItem("inspa:chrome-theme")).toBe("light");
  });

  it("still works when localStorage throws", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const a = await load();
    expect(a.applyStoredAppearance()).toBe("system");
    expect(() => a.setCanvasTone("neutral")).not.toThrow();
    expect(a.getCanvasTone()).toBe("neutral");
  });

  it("is exported from the kit", async () => {
    vi.resetModules();
    const kit = await import("./index.js");
    expect(typeof kit.setCanvasTone).toBe("function");
    expect(typeof kit.getCanvasTone).toBe("function");
    expect(typeof kit.applyStoredAppearance).toBe("function");
  });
});

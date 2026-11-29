// Appearance (#216, now a view of Neutral light, #463): the canvas tone lives on <html data-canvas>, is remembered per viewer, and still works when
// storage throws.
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

describe("canvas tone (#216)", () => {
  it("is warm by default and puts no attribute on <html>", async () => {
    const a = await load();
    expect(a.getCanvasTone()).toBe("warm");
    expect(a.applyStoredAppearance()).toBe("warm");
    expect(html().hasAttribute("data-canvas")).toBe(false);
  });

  it('setCanvasTone("neutral") sets data-canvas and survives a reload of the module', async () => {
    const a = await load();
    a.setCanvasTone("neutral");
    expect(html().getAttribute("data-canvas")).toBe("neutral");
    expect(a.getCanvasTone()).toBe("neutral");

    html().removeAttribute("data-canvas"); // a new page: nothing on <html> yet
    const b = await load();
    expect(b.getCanvasTone()).toBe("neutral");
    expect(b.applyStoredAppearance()).toBe("neutral");
    expect(html().getAttribute("data-canvas")).toBe("neutral");
  });

  it('"warm" removes the attribute and the stored choice', async () => {
    const a = await load();
    a.setCanvasTone("neutral");
    a.setCanvasTone("warm");
    expect(html().hasAttribute("data-canvas")).toBe(false);
    expect(a.getCanvasTone()).toBe("warm");

    const b = await load();
    expect(b.applyStoredAppearance()).toBe("warm");
    expect(html().hasAttribute("data-canvas")).toBe(false);
  });

  it("still works when localStorage throws: the tone holds for the page", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const a = await load();
    expect(a.getCanvasTone()).toBe("warm");
    expect(() => a.applyStoredAppearance()).not.toThrow();
    expect(() => a.setCanvasTone("neutral")).not.toThrow();
    expect(html().getAttribute("data-canvas")).toBe("neutral");
    expect(a.getCanvasTone()).toBe("neutral");
    a.setCanvasTone("warm");
    expect(html().hasAttribute("data-canvas")).toBe(false);
    expect(a.getCanvasTone()).toBe("warm");
  });

  it("still works when storage methods throw (quota, blocked writes)", async () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    vi.stubGlobal("localStorage", throwing);
    const a = await load();
    expect(a.applyStoredAppearance()).toBe("warm");
    a.setCanvasTone("neutral");
    expect(html().getAttribute("data-canvas")).toBe("neutral");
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

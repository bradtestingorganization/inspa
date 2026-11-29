// Appearance > theme (#218, master doc > DS-Dark > Rules > 'System by default'): System, Light or Dark on the
// editor's <html data-theme>, remembered per viewer, live under System, safe when storage throws, and never inside
// a frame's document ('The user's app is never recoloured').
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Appearance = typeof import("./appearance.js");

/** A fresh copy of the module, as after a page reload. */
async function load(): Promise<Appearance> {
  vi.resetModules();
  return import("./appearance.js");
}

const html = () => document.documentElement;

/** A controllable `prefers-color-scheme: dark` query: `flip(true)` is the OS going dark. */
function mockOs(dark: boolean) {
  const handlers = new Set<() => void>();
  const query = {
    get matches() {
      return dark;
    },
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_: string, fn: () => void) => handlers.add(fn),
    removeEventListener: (_: string, fn: () => void) => handlers.delete(fn),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => {
      if (q !== "(prefers-color-scheme: dark)") throw new Error(`unexpected query ${q}`);
      return query;
    }),
  );
  return {
    flip(next: boolean) {
      dark = next;
      for (const fn of [...handlers]) fn();
    },
    listening: () => handlers.size,
  };
}

const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function reset() {
  vi.unstubAllGlobals();
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  localStorage.clear();
  html().removeAttribute("data-theme");
  html().removeAttribute("data-canvas");
  document.body.innerHTML = "";
}

beforeEach(reset);
afterEach(reset);

describe("theme (#218)", () => {
  it("is System by default: no data-theme, and the OS decides what shows", async () => {
    mockOs(true);
    const a = await load();
    expect(a.getTheme()).toBe("system");
    a.applyStoredAppearance();
    expect(html().hasAttribute("data-theme")).toBe(false);
    expect(a.getResolvedTheme()).toBe("dark");
  });

  it.each([
    ["light", "light"],
    ["dark", "dark"],
    ["system", null],
  ] as const)('setTheme("%s") puts data-theme=%s on <html> and survives a reload', async (theme, attr) => {
    mockOs(false);
    const a = await load();
    a.setTheme(theme === "system" ? "dark" : "system"); // start from the other state
    a.setTheme(theme);
    expect(html().getAttribute("data-theme")).toBe(attr);
    expect(a.getTheme()).toBe(theme);

    html().removeAttribute("data-theme"); // a new page: nothing on <html> yet
    const b = await load();
    expect(b.getTheme()).toBe(theme);
    b.applyStoredAppearance();
    expect(html().getAttribute("data-theme")).toBe(attr);
  });

  it("reads the choice chromeTheme.ts saved, so nobody's pick is lost", async () => {
    localStorage.setItem("inspa:chrome-theme", "light");
    const a = await load();
    expect(a.getTheme()).toBe("light");
    a.applyStoredAppearance();
    expect(html().getAttribute("data-theme")).toBe("light");
  });

  it("System follows a matchMedia change live, without a reload; a pinned theme ignores the OS", async () => {
    const os = mockOs(false);
    const a = await load();
    a.applyStoredAppearance();
    const seen: string[] = [];
    const off = a.onThemeChange((t) => seen.push(t));
    expect(a.getResolvedTheme()).toBe("light");

    os.flip(true);
    expect(a.getResolvedTheme()).toBe("dark");
    expect(html().hasAttribute("data-theme")).toBe(false); // the CSS media query does the recolouring
    os.flip(false);
    expect(seen).toEqual(["dark", "light"]);

    a.setTheme("light");
    expect(os.listening()).toBe(0); // pinned: no longer listening
    os.flip(true);
    expect(a.getResolvedTheme()).toBe("light");
    expect(seen).toEqual(["dark", "light"]);

    a.setTheme("system"); // back to the OS, which is dark now
    expect(seen).toEqual(["dark", "light", "dark"]);
    expect(os.listening()).toBe(1);
    off();
    os.flip(false);
    expect(seen).toHaveLength(3);
  });

  it("still works when localStorage throws: the theme holds for the page", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    mockOs(false);
    const a = await load();
    expect(a.getTheme()).toBe("system");
    expect(() => a.applyStoredAppearance()).not.toThrow();
    expect(() => a.setTheme("dark")).not.toThrow();
    expect(html().getAttribute("data-theme")).toBe("dark");
    expect(a.getTheme()).toBe("dark");
    a.setTheme("system");
    expect(html().hasAttribute("data-theme")).toBe(false);
  });

  it("still works when storage methods throw or matchMedia is missing", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    vi.stubGlobal("matchMedia", undefined);
    const a = await load();
    expect(() => a.applyStoredAppearance()).not.toThrow();
    expect(a.getResolvedTheme()).toBe("light");
    a.setTheme("light");
    expect(html().getAttribute("data-theme")).toBe("light");
    expect(a.getTheme()).toBe("light");
  });

  it("never reaches a frame's document: the user's app keeps its own theme", async () => {
    mockOs(true);
    const frame = document.createElement("iframe");
    frame.title = "Your app";
    document.body.append(frame);
    const appDoc = frame.contentDocument!;
    appDoc.documentElement.setAttribute("data-theme", "brand"); // the app's own theme attribute
    const a = await load();

    for (const t of ["dark", "light", "system"] as const) {
      a.setTheme(t);
      a.setCanvasTone(t === "dark" ? "neutral" : "warm");
      a.applyStoredAppearance();
      expect(appDoc.documentElement.getAttribute("data-theme")).toBe("brand");
      expect(appDoc.documentElement.hasAttribute("data-canvas")).toBe(false);
    }
    // And an app with no theme of its own gets none from the editor.
    appDoc.documentElement.removeAttribute("data-theme");
    a.setTheme("dark");
    expect(html().getAttribute("data-theme")).toBe("dark");
    expect(appDoc.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("is exported from the kit", async () => {
    vi.resetModules();
    const kit = await import("./index.js");
    expect(kit.THEMES).toEqual(["system", "light", "dark"]);
    for (const fn of [kit.getTheme, kit.setTheme, kit.getResolvedTheme, kit.onThemeChange]) expect(typeof fn).toBe("function");
  });
});

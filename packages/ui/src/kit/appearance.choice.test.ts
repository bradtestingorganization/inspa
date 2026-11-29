// Appearance, the four choices (#463, master doc > E14 System > SY-4 "Three themes"): System, Warm light, Neutral
// light and Dark on the editor's <html>, remembered per viewer under one key, the old canvas tone folded in, the old
// two-control API kept as a view of the one choice, and never inside a frame's document.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Appearance = typeof import("./appearance.js");

/** A fresh copy of the module, as after a page reload. */
async function load(): Promise<Appearance> {
  vi.resetModules();
  return import("./appearance.js");
}

const html = () => document.documentElement;
const attrs = () => [html().getAttribute("data-theme"), html().getAttribute("data-canvas")];
const stored = () => [localStorage.getItem("inspa:chrome-theme"), localStorage.getItem("inspa:canvas-tone")];

/** A controllable `prefers-color-scheme: dark` query. */
function mockOs(dark: boolean) {
  const handlers = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return dark;
      },
      addEventListener: (_: string, fn: () => void) => handlers.add(fn),
      removeEventListener: (_: string, fn: () => void) => handlers.delete(fn),
    })),
  );
  return {
    flip(next: boolean) {
      dark = next;
      for (const fn of [...handlers]) fn();
    },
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

describe("appearance: the four choices (#463)", () => {
  it("offers System, Warm light, Neutral light and Dark, in that order, with E14's names", async () => {
    const a = await load();
    expect(a.APPEARANCES).toEqual(["system", "warm", "neutral", "dark"]);
    expect(a.APPEARANCES.map((x) => a.APPEARANCE_LABELS[x])).toEqual(["System", "Warm light", "Neutral light", "Dark"]);
  });

  it.each([
    ["system", null, null, null],
    ["warm", "light", null, "light"],
    ["neutral", "light", "neutral", "neutral"],
    ["dark", "dark", null, "dark"],
  ] as const)("%s: data-theme=%s data-canvas=%s on <html>, stored as %s, and back after a reload", async (choice, theme, canvas, key) => {
    mockOs(false);
    const a = await load();
    a.setAppearance(choice === "dark" ? "neutral" : "dark"); // start from another state
    a.setAppearance(choice);
    expect(attrs()).toEqual([theme, canvas]);
    expect(a.getAppearance()).toBe(choice);
    expect(stored()).toEqual([key, null]);

    html().removeAttribute("data-theme"); // a new page: nothing on <html> yet
    html().removeAttribute("data-canvas");
    const b = await load();
    expect(b.getAppearance()).toBe(choice);
    b.applyStoredAppearance();
    expect(attrs()).toEqual([theme, canvas]);
  });

  it("Neutral light is light on a dark OS: data-theme is pinned light, so nothing reads it as dark", async () => {
    mockOs(true);
    const a = await load();
    a.setAppearance("neutral");
    expect(html().getAttribute("data-theme")).toBe("light");
    expect(a.getResolvedAppearance()).toBe("neutral");
    expect(a.getResolvedTheme()).toBe("light");
  });

  it("System resolves to Warm light or Dark from the OS, live, and tells both kinds of subscriber", async () => {
    const os = mockOs(false);
    const a = await load();
    a.applyStoredAppearance();
    const looks: string[] = [];
    const themes: string[] = [];
    const offLook = a.onAppearanceChange((x) => looks.push(x));
    const offTheme = a.onThemeChange((x) => themes.push(x));
    expect(a.getResolvedAppearance()).toBe("warm");
    os.flip(true);
    expect(a.getResolvedAppearance()).toBe("dark");
    os.flip(false);
    expect(looks).toEqual(["dark", "warm"]);
    expect(themes).toEqual(["dark", "light"]);

    // Warm to Neutral is a new look but the same light theme: an on-dark logo need not change.
    a.setAppearance("neutral");
    expect(looks).toEqual(["dark", "warm", "neutral"]);
    expect(themes).toEqual(["dark", "light"]);
    os.flip(true); // pinned: the OS no longer matters
    expect(looks).toHaveLength(3);
    a.setAppearance("dark");
    expect(looks.at(-1)).toBe("dark");
    expect(themes.at(-1)).toBe("dark");
    offLook();
    offTheme();
  });

  it("an unknown value is System", async () => {
    const a = await load();
    a.setAppearance("sepia" as never);
    expect(a.getAppearance()).toBe("system");
    expect(attrs()).toEqual([null, null]);
  });

  it("holds for the page when storage throws", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const a = await load();
    expect(a.getAppearance()).toBe("system");
    expect(() => a.applyStoredAppearance()).not.toThrow();
    a.setAppearance("neutral");
    expect(attrs()).toEqual(["light", "neutral"]);
    expect(a.getAppearance()).toBe("neutral");
  });

  it("never reaches a frame's document: the user's app keeps its own theme", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const appDoc = frame.contentDocument!;
    appDoc.documentElement.setAttribute("data-theme", "brand");
    const a = await load();
    for (const x of ["warm", "neutral", "dark", "system"] as const) {
      a.setAppearance(x);
      expect(appDoc.documentElement.getAttribute("data-theme")).toBe("brand");
      expect(appDoc.documentElement.hasAttribute("data-canvas")).toBe(false);
    }
  });

  it("is exported from the kit", async () => {
    vi.resetModules();
    const kit = await import("./index.js");
    expect(kit.APPEARANCES).toHaveLength(4);
    for (const fn of [kit.getAppearance, kit.setAppearance, kit.getResolvedAppearance, kit.onAppearanceChange]) expect(typeof fn).toBe("function");
  });
});

describe("appearance: the old canvas tone folds in (#463 migration of #216)", () => {
  it.each([
    // [stored theme, stored tone, choice]
    [null, "neutral", "neutral"],
    ["light", "neutral", "neutral"],
    ["system", "neutral", "neutral"],
    ["bogus", "neutral", "neutral"],
    ["dark", "neutral", "dark"],
    ["light", "warm", "warm"],
    [null, "warm", "system"],
  ] as const)("theme %s with tone %s becomes %s; boot rewrites the key and drops the tone", async (theme, tone, choice) => {
    if (theme) localStorage.setItem("inspa:chrome-theme", theme);
    localStorage.setItem("inspa:canvas-tone", tone);
    const a = await load();
    expect(a.getAppearance()).toBe(choice);
    a.applyStoredAppearance();
    expect(a.getAppearance()).toBe(choice);
    expect(stored()).toEqual([{ system: null, warm: "light", neutral: "neutral", dark: "dark" }[choice], null]);
    const b = await load();
    expect(b.getAppearance()).toBe(choice);
  });

  it("a stored choice with no tone is left as it is", async () => {
    localStorage.setItem("inspa:chrome-theme", "neutral");
    const a = await load();
    expect(a.applyStoredAppearance()).toBe("neutral");
    expect(stored()).toEqual(["neutral", null]);
    expect(attrs()).toEqual(["light", "neutral"]);
  });
});

describe("appearance: the two older controls are views of the one choice", () => {
  it("Theme: Neutral light reads as Light; Light keeps Neutral; Dark and System replace it", async () => {
    const a = await load();
    a.setAppearance("neutral");
    expect(a.getTheme()).toBe("light");
    a.setTheme("light");
    expect(a.getAppearance()).toBe("neutral");
    a.setTheme("dark");
    expect(a.getAppearance()).toBe("dark");
    a.setTheme("light");
    expect(a.getAppearance()).toBe("warm");
    a.setTheme("system");
    expect(a.getAppearance()).toBe("system");
  });

  it("Canvas: Neutral picks Neutral light from any choice; Warm turns Neutral light into Warm light and leaves others", async () => {
    const a = await load();
    for (const from of ["system", "warm", "dark"] as const) {
      a.setAppearance(from);
      expect(a.getCanvasTone()).toBe("warm");
      a.setCanvasTone("warm");
      expect(a.getAppearance()).toBe(from);
      a.setCanvasTone("neutral");
      expect(a.getAppearance()).toBe("neutral");
      expect(a.getCanvasTone()).toBe("neutral");
    }
    a.setCanvasTone("warm");
    expect(a.getAppearance()).toBe("warm");
    expect(attrs()).toEqual(["light", null]);
  });
});

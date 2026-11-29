// Appearance, three choices and two themes (#596, master doc > E14 System > SY-4 "Two themes"; Decisions > Themes):
// System, Light (neutral) and Dark on the editor's <html>, remembered per viewer under one key, every older stored value
// (Warm light, Neutral light, the old canvas tone) migrated, and never inside a frame's document.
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

describe("appearance: three choices, two themes (#596)", () => {
  it("offers exactly System, Light and Dark, in that order, with E14's names: no Warm light, no fourth choice", async () => {
    const a = await load();
    expect(a.APPEARANCES).toEqual(["system", "light", "dark"]);
    expect(a.APPEARANCES.map((x) => a.APPEARANCE_LABELS[x])).toEqual(["System", "Light", "Dark"]);
    expect(Object.keys(a.APPEARANCE_LABELS)).toHaveLength(3);
    expect(a.THEMES).toEqual(a.APPEARANCES);
  });

  it.each([
    ["system", null, null],
    ["light", "light", "light"],
    ["dark", "dark", "dark"],
  ] as const)("%s: data-theme=%s on <html>, no data-canvas, stored as %s, and back after a reload", async (choice, theme, key) => {
    mockOs(false);
    const a = await load();
    a.setAppearance(choice === "dark" ? "light" : "dark"); // start from another state
    html().setAttribute("data-canvas", "neutral"); // a leftover from #463
    a.setAppearance(choice);
    expect(attrs()).toEqual([theme, null]);
    expect(a.getAppearance()).toBe(choice);
    expect(stored()).toEqual([key, null]);

    html().removeAttribute("data-theme"); // a new page: nothing on <html> yet
    const b = await load();
    expect(b.getAppearance()).toBe(choice);
    b.applyStoredAppearance();
    expect(attrs()).toEqual([theme, null]);
  });

  it("Light is light on a dark OS: data-theme is pinned light", async () => {
    mockOs(true);
    const a = await load();
    a.setAppearance("light");
    expect(html().getAttribute("data-theme")).toBe("light");
    expect(a.getResolvedAppearance()).toBe("light");
    expect(a.getResolvedTheme()).toBe("light");
  });

  it("System resolves to Light or Dark from the OS, live, and tells both kinds of subscriber", async () => {
    const os = mockOs(false);
    const a = await load();
    a.applyStoredAppearance();
    const looks: string[] = [];
    const themes: string[] = [];
    const offLook = a.onAppearanceChange((x) => looks.push(x));
    const offTheme = a.onThemeChange((x) => themes.push(x));
    expect(a.getResolvedAppearance()).toBe("light");
    os.flip(true);
    expect(a.getResolvedAppearance()).toBe("dark");
    os.flip(false);
    expect(looks).toEqual(["dark", "light"]);
    expect(themes).toEqual(["dark", "light"]);

    a.setAppearance("light"); // same theme on screen: nobody is told
    expect(looks).toHaveLength(2);
    os.flip(true); // pinned: the OS no longer matters
    expect(looks).toHaveLength(2);
    a.setAppearance("dark");
    expect(looks.at(-1)).toBe("dark");
    expect(themes.at(-1)).toBe("dark");
    offLook();
    offTheme();
  });

  it.each(["warm", "neutral", "sepia"])("an unknown or retired value (%s) set from code is System", async (v) => {
    const a = await load();
    a.setAppearance(v as never);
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
    a.setAppearance("dark");
    expect(attrs()).toEqual(["dark", null]);
    expect(a.getAppearance()).toBe("dark");
  });

  it("never reaches a frame's document: the user's app keeps its own theme", async () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const appDoc = frame.contentDocument!;
    appDoc.documentElement.setAttribute("data-theme", "brand");
    const a = await load();
    for (const x of ["light", "dark", "system"] as const) {
      a.setAppearance(x);
      expect(appDoc.documentElement.getAttribute("data-theme")).toBe("brand");
      expect(appDoc.documentElement.hasAttribute("data-canvas")).toBe(false);
    }
  });

  it("is exported from the kit", async () => {
    vi.resetModules();
    const kit = await import("./index.js");
    expect(kit.APPEARANCES).toHaveLength(3);
    for (const fn of [kit.getAppearance, kit.setAppearance, kit.getResolvedAppearance, kit.onAppearanceChange]) expect(typeof fn).toBe("function");
  });
});

describe("appearance: every older stored value migrates (#596)", () => {
  it.each([
    // [stored theme, stored tone, choice]
    ["light", null, "light"], // #218 Light, then #463 Warm light
    ["neutral", null, "light"], // #463 Neutral light
    ["warm", null, "light"],
    ["warm-light", null, "light"],
    ["neutral-light", null, "light"],
    [null, "neutral", "light"], // #216's canvas tone, nothing chosen
    ["light", "neutral", "light"],
    ["system", "neutral", "light"],
    ["bogus", "neutral", "light"],
    ["neutral", "warm", "light"],
    ["light", "warm", "light"],
    ["dark", "neutral", "dark"], // Dark stays Dark
    ["dark", null, "dark"],
    [null, "warm", "system"],
    ["system", null, "system"],
    ["bogus", null, "system"],
    [null, null, "system"],
  ] as const)("theme %s with tone %s becomes %s; boot rewrites the key and drops the tone", async (theme, tone, choice) => {
    if (theme) localStorage.setItem("inspa:chrome-theme", theme);
    if (tone) localStorage.setItem("inspa:canvas-tone", tone);
    html().setAttribute("data-canvas", "neutral");
    const a = await load();
    expect(a.getAppearance()).toBe(choice);
    expect(a.applyStoredAppearance()).toBe(choice);
    expect(attrs()).toEqual([choice === "system" ? null : choice, null]);
    expect(stored()).toEqual([choice === "system" ? null : choice, null]);
    const b = await load();
    expect(b.getAppearance()).toBe(choice);
  });

  it("migrateStored is the one table both boots use", async () => {
    const a = await load();
    expect(a.migrateStored("neutral", null)).toBe("light");
    expect(a.migrateStored(null, "neutral")).toBe("light");
    expect(a.migrateStored("dark", "neutral")).toBe("dark");
    expect(a.migrateStored(null, null)).toBe("system");
  });
});

describe("appearance: the older APIs are views of the one choice", () => {
  it("Theme is the appearance: System, Light, Dark", async () => {
    const a = await load();
    for (const t of ["light", "dark", "system"] as const) {
      a.setTheme(t);
      expect(a.getAppearance()).toBe(t);
      expect(a.getTheme()).toBe(t);
    }
  });

  it("Canvas tone is an alias that does nothing new: always neutral, setting it changes nothing", async () => {
    const a = await load();
    for (const from of ["system", "light", "dark"] as const) {
      a.setAppearance(from);
      expect(a.getCanvasTone()).toBe("neutral");
      a.setCanvasTone("warm");
      a.setCanvasTone("neutral");
      expect(a.getAppearance()).toBe(from);
      expect(html().hasAttribute("data-canvas")).toBe(false);
    }
    expect(a.CANVAS_TONES).toEqual(["neutral"]);
  });
});

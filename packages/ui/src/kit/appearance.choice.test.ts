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

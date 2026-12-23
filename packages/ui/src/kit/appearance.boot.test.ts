// The head boot script (#218): public/appearance-boot.js puts the stored theme and canvas tone on <html> before the
// first frame (the module bundle runs too late for that). It must do exactly what applyStoredAppearance() does.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const ui = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const boot = readFileSync(join(ui, "public", "appearance-boot.js"), "utf8");
const indexHtml = readFileSync(join(ui, "index.html"), "utf8");

const html = () => document.documentElement;
const runBoot = () => new Function(boot)();
const attrs = () => [html().getAttribute("data-theme"), html().getAttribute("data-canvas")];

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.cookie = "inspa-theme=; path=/; max-age=0";
  html().removeAttribute("data-theme");
  html().removeAttribute("data-canvas");
});

describe("appearance-boot.js (#218)", () => {
  const stored = () => [localStorage.getItem("inspa:chrome-theme"), localStorage.getItem("inspa:canvas-tone")];

  it("takes the choice made last on Home or another project, each on a port with storage of its own", () => {
    localStorage.setItem("inspa:chrome-theme", "light");
    document.cookie = "inspa-theme=dark; path=/";
    runBoot();
    expect([...attrs(), ...stored()]).toEqual(["dark", null, "dark", null]);
    document.cookie = "inspa-theme=system; path=/";
    runBoot();
    expect([...attrs(), ...stored()]).toEqual([null, null, null, null]);
  });

  // Every stored state, including the old canvas tone (#216) that #463 folds into the theme: the script and the module
  // put the same attributes on <html> and leave storage the same (the tone migrated, its key gone).
  it.each([
    [null, null],
    ["light", null],
    ["neutral", null],
    ["dark", null],
    [null, "neutral"],
    ["light", "neutral"],
    ["dark", "neutral"],
    ["system", "warm"],
    ["system", "neutral"],
    ["bogus", "neutral"],
    ["neutral", "warm"],
    ["warm", null],
    ["warm-light", null],
    ["neutral-light", null],
    ["system", null],
  ])("theme %s, tone %s: the same <html> attributes and storage as applyStoredAppearance()", async (theme, tone) => {
    const seed = () => {
      localStorage.clear();
      if (theme) localStorage.setItem("inspa:chrome-theme", theme);
      if (tone) localStorage.setItem("inspa:canvas-tone", tone);
      html().setAttribute("data-theme", "stale");
      html().setAttribute("data-canvas", "stale");
    };
    seed();
    runBoot();
    const fromBoot = [...attrs(), ...stored()];

    seed();
    vi.resetModules();
    const kit = await import("./appearance.js");
    kit.applyStoredAppearance();
    expect(fromBoot).toEqual([...attrs(), ...stored()]);
    expect(stored()[1]).toBeNull();
  });

  // #596: two themes. Every old light value (Warm light, Neutral light, the canvas tone) is Light before the first
  // frame, data-canvas is removed, and the key is rewritten so the next start reads plain "light".
  it.each([
    ["light", null],
    ["neutral", null],
    ["warm", null],
    ["warm-light", null],
    ["neutral-light", null],
    [null, "neutral"],
  ])("theme %s, tone %s migrates to Light (data-theme=light, no data-canvas, stored 'light')", (theme, tone) => {
    if (theme) localStorage.setItem("inspa:chrome-theme", theme);
    if (tone) localStorage.setItem("inspa:canvas-tone", tone);
    html().setAttribute("data-canvas", "neutral");
    runBoot();
    expect(attrs()).toEqual(["light", null]);
    expect(stored()).toEqual(["light", null]);
    html().removeAttribute("data-theme");
    runBoot(); // the next start reads the migrated key
    expect(attrs()).toEqual(["light", null]);
  });

  it("Dark stays Dark, even with the old neutral tone under it; nothing stored stays System", () => {
    localStorage.setItem("inspa:chrome-theme", "dark");
    localStorage.setItem("inspa:canvas-tone", "neutral");
    runBoot();
    expect(attrs()).toEqual(["dark", null]);
    expect(stored()).toEqual(["dark", null]);
    localStorage.clear();
    html().removeAttribute("data-theme");
    runBoot();
    expect(attrs()).toEqual([null, null]);
    expect(stored()).toEqual([null, null]);
  });

  it("does not throw when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(runBoot).not.toThrow();
    expect(attrs()).toEqual([null, null]);
  });

  it("index.html loads it as a blocking classic script in <head>, before the module bundle", () => {
    const head = indexHtml.slice(0, indexHtml.indexOf("</head>"));
    expect(head).toMatch(/<script src="\/appearance-boot\.js"><\/script>/);
    expect(head).not.toMatch(/<script[^>]*src="\/appearance-boot\.js"[^>]*(?:defer|async|type="module")/);
    expect(indexHtml.indexOf("/appearance-boot.js")).toBeLessThan(indexHtml.indexOf("/src/main.tsx"));
  });
});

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
  html().removeAttribute("data-theme");
  html().removeAttribute("data-canvas");
});

describe("appearance-boot.js (#218)", () => {
  it.each([
    [null, null],
    ["light", null],
    ["dark", "neutral"],
    ["system", "warm"],
    ["bogus", "neutral"],
  ])("theme %s, tone %s: the same <html> attributes as applyStoredAppearance()", async (theme, tone) => {
    if (theme) localStorage.setItem("inspa:chrome-theme", theme);
    if (tone) localStorage.setItem("inspa:canvas-tone", tone);
    html().setAttribute("data-theme", "stale");
    runBoot();
    const fromBoot = attrs();

    html().setAttribute("data-theme", "stale");
    html().removeAttribute("data-canvas");
    vi.resetModules();
    const kit = await import("./appearance.js");
    kit.applyStoredAppearance();
    expect(fromBoot).toEqual(attrs());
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

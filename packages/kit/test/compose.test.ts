// The kit's sheets compose (#748): the editor loads every kit stylesheet at once, so no part may be redrawn by another
// sheet's rule. Two halves:
//  - a static scan, always run: every class selector defined bare (unscoped, `.name { … }`) in more than one exported
//    sheet, which fails on any name outside a short, commented allow-list;
//  - the real cascade in Chromium (specificity, :where(), @media and custom properties, which jsdom doesn't do: it
//    orders by source only and skips media queries), with every exported sheet in one page, in export order and
//    reversed. Skipped when Playwright's Chromium isn't installed (the CI unit job doesn't install it).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kit, read } from "./css";

const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, unknown> };
/** Every stylesheet the kit exports, in export order. */
const SHEETS = Object.values(pkg.exports)
  .filter((v): v is string => typeof v === "string" && v.endsWith(".css"))
  .map((v) => v.slice(2));

/**
 * Bare class names more than one sheet defines on purpose, each with why. A new name is never added here without a
 * reason: scope or rename one of the two instead.
 */
const SHARED: Record<string, string> = {
  // Pre-existing, listed on #563 to check (see classes.test.ts): each still has to be renamed or merged.
  ".v-stepn": "pre-existing: connectors.css and rail.css (#563)",
  ".v-acts": "pre-existing: connectors.css and inspector.css, the same row of actions (#563)",
  ".v-note": "pre-existing: connectors.css (canvas note) and inspector.css (muted note) (#563)",
  // A deliberate extension: canvas.css draws the cursor, people.css adds only the idle fade's transition (PP-1).
  ".k-cursor": "people.css extends canvas.css's cursor with its idle fade (PP-1)",
};

/** Bare class selectors (`.name`, nothing else) in a sheet, at any depth. */
export function bareClasses(src: string): Set<string> {
  const out = new Set<string>();
  for (const m of src.matchAll(/([^{};]+)\{/g))
    for (const sel of topLevelList(m[1]!)) {
      const s = sel.trim();
      if (/^\.[\w-]+$/.test(s)) out.add(s);
    }
  return out;
}

/**
 * A selector list split at its own commas only: the commas inside `:is(…)`, `:where(…)`, `:not(…)` or `:has(…)` belong
 * to one compound selector (`.a :is(.b, .c)` defines neither `.b` nor `.c` bare).
 */
export function topLevelList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth > 0) depth--;
    else if (c === "," && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out;
}

/** Each bare class two or more sheets define, with those sheets. */
export function duplicates(sources: Record<string, string>): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const [file, src] of Object.entries(sources)) for (const name of bareClasses(src)) owners.set(name, [...(owners.get(name) ?? []), file]);
  return new Map([...owners].filter(([, files]) => files.length > 1).sort(([a], [b]) => a.localeCompare(b)));
}

describe("the bare-class scan", () => {
  it("counts a bare class in a top-level list, never one inside :is()/:where()/:not() or an attribute", () => {
    const src = `.a, .b { x: 1 }
.s[data-x="1,2"] :is(.c, .d, .e), .f { x: 1 }
.g:not(.h, .i) > :where(.j, .k) { x: 1 }
@media (min-width: 1px) { .l, .m:hover { x: 1 } }`;
    expect([...bareClasses(src)].sort()).toEqual([".a", ".b", ".f", ".l"]);
  });
});

describe("kit sheets compose: no bare class in two sheets (#748)", () => {
  const dups = duplicates(Object.fromEntries(SHEETS.map((f) => [f, read(f)])));

  it("reads every exported sheet", () => {
    expect(SHEETS).toEqual(expect.arrayContaining(["rail.css", "composer.css", "runs.css", "connectors.css", "shell.css"]));
    for (const f of SHEETS) expect(existsSync(join(kit, f))).toBe(true);
  });

  it("lists the duplicates and allows only the commented ones", () => {
    console.log(`bare classes in more than one kit sheet:\n${[...dups].map(([n, f]) => `  ${n}: ${f.join(", ")}`).join("\n")}`);
    expect([...dups.keys()].filter((n) => !(n in SHARED))).toEqual([]);
  });

  it("keeps the allow-list honest: every allowed name still clashes", () => {
    expect(Object.keys(SHARED).filter((n) => !dups.has(n))).toEqual([]);
  });
});

const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

const BODY = `
<div class="v-menu v-cmenu" role="listbox"><div class="v-li" role="option">Globex<span class="v-kind" id="tag">component</span></div></div>
<nav class="v-dock"><section class="v-pan"><div class="v-list v-tree">
  <div class="v-li"><span class="v-kind" id="glyph"></span>Card</div>
  <div class="v-li"><span class="v-kind v-kind--comp" id="comp"></span>StatusPill</div>
</div></section></nav>
<div class="e-dark" id="dark"><div class="v-tray" id="tray"><div class="hd"><b>Runs</b>
  <span class="v-seg"><button type="button" aria-pressed="true" id="on">Everyone</button><button type="button" aria-pressed="false">Mine</button></span>
</div></div></div>
<div class="v-frame v-flow-out" id="out"></div><div class="v-frame v-flow-dim" id="dim"></div><div class="v-frame" data-flow-dim id="attr"></div>
<div class="v-frame v-flow-in" id="in"></div>`;

type Page = import("playwright").Page;
type Browser = import("playwright").Browser;

describe.skipIf(!chromiumAvailable)("kit sheets compose in Chromium, in either load order (#748)", () => {
  let browser: Browser;
  beforeAll(async () => {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => browser?.close());

  async function load(order: string[], motion: "no-preference" | "reduce" = "no-preference"): Promise<Page> {
    const page = await browser.newPage();
    // Light OS: .e-dark is the dark path under test (the OS-dark and [data-theme] paths reuse the same token).
    await page.emulateMedia({ colorScheme: "light", reducedMotion: motion });
    const styles = order.map((f) => `<style data-sheet="${f}">${readFileSync(join(kit, f), "utf8")}</style>`).join("\n");
    await page.setContent(`<!doctype html><html><head>${styles}</head><body>${BODY}</body></html>`);
    return page;
  }
  const style = (page: Page, id: string, props: string[]) =>
    page.evaluate(
      ([id, props]) => {
        const cs = getComputedStyle(document.getElementById(id as string)!);
        return Object.fromEntries((props as string[]).map((p) => [p, cs.getPropertyValue(p)]));
      },
      [id, props] as const,
    );
  /** The relative luminance of a computed `rgb()`/`rgba()` over an opaque ground. */
  const luminance = (c: string, under = [0, 0, 0]) => {
    const [r, g, b, a = 1] = c.match(/[\d.]+/g)!.map(Number);
    const mix = [r!, g!, b!].map((v, i) => v * a + under[i]! * (1 - a));
    const lin = mix.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
  };

  for (const [name, order] of [
    ["export order", SHEETS],
    ["reversed", [...SHEETS].reverse()],
  ] as const) {
    it(`${name}: the @ list's .v-kind is a plain tag, the Layers .v-kind the 9 px glyph box`, async () => {
      const page = await load(order);
      const tag = await style(page, "tag", ["border-top-width", "border-top-style", "width"]);
      expect(tag["border-top-style"]).toBe("none");
      expect(tag["border-top-width"]).toBe("0px");
      // Auto width: as wide as its text, not 9 px.
      expect(parseFloat(tag.width!)).toBeGreaterThan(20);
      const glyph = await style(page, "glyph", ["width", "height", "border-top-width", "border-top-style"]);
      // Chromium's computed border width snaps 1.5 px down to a whole pixel; the drawn box is the point here.
      expect(glyph).toMatchObject({ width: "9px", height: "9px", "border-top-style": "solid" });
      expect(parseFloat(glyph["border-top-width"]!)).toBeGreaterThanOrEqual(1);
      const comp = await style(page, "comp", ["width"]);
      expect(comp.width).toBe("8px");
      await page.close();
    });

    it(`${name}: the runs tray's on segment is lighter than the tray's --float in .e-dark`, async () => {
      const page = await load(order);
      const tray = await style(page, "tray", ["background-color"]);
      const on = await style(page, "on", ["background-color"]);
      const ground = tray["background-color"]!.match(/[\d.]+/g)!
        .map(Number)
        .slice(0, 3);
      expect(luminance(on["background-color"]!, ground)).toBeGreaterThan(luminance(tray["background-color"]!));
      await page.close();
    });

    it(`${name}: every flow-dim name is 30% on one transition, instant under reduced motion`, async () => {
      const page = await load(order);
      for (const id of ["out", "dim", "attr"]) {
        const s = await style(page, id, ["opacity", "transition-property", "transition-duration"]);
        expect(s).toEqual({ opacity: "0.3", "transition-property": "opacity", "transition-duration": "0.22s" });
      }
      expect((await style(page, "in", ["opacity"])).opacity).toBe("1");
      await page.close();
      const still = await load(order, "reduce");
      for (const id of ["out", "dim", "attr"]) {
        const s = await style(still, id, ["opacity", "transition-duration"]);
        expect(s).toEqual({ opacity: "0.3", "transition-duration": "0s" });
      }
      await still.close();
    });
  }
});

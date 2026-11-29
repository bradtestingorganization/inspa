// E14 SY-5 window sizes and SY-2 targets, focus and reduced motion across the kit's v2 chrome (#658). Vitest stubs
// CSS and jsdom does not evaluate viewport media queries, so this reads the stylesheets (test/css.ts) per media block,
// as runs.test.ts reads the 760 px tray cap; the real-browser screenshots at each window size carry the visual proof.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, decl, kit, read, ruleOf, rules } from "./css";

const BELOW_1440 = "@media (max-width: 1439px) {";
const rail = read("rail.css");
const insp = read("inspector.css");
const composer = read("composer.css");
const px = (v: string | undefined) => Number(v?.match(/^(\d+(?:\.\d+)?)px$/)?.[1] ?? Number.NaN);

/** Every block that opens with `head` in `src`, matched by brace depth. */
function blocks(src: string, head: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf(head); at >= 0; at = src.indexOf(head, at + head.length)) out.push(block(src.slice(at), head));
  return out;
}

describe("SY-5 window sizes", () => {
  it("1440 and up: the inspector is 296 px (280 to 420) and the rail panel 264 px (220 to 400), as E02 draws them", () => {
    const pan = ruleOf(rail)(".v-pan");
    expect(decl(pan, "--v-pan-base")).toBe("264px");
    expect(decl(pan, "width")).toBe("clamp(220px, var(--v-pan-w, var(--v-pan-base)), 400px)");
    const frame = ruleOf(insp)(".v-insp");
    expect(decl(frame, "--v-insp-base")).toBe("296px");
    expect(decl(frame, "width")).toBe("var(--v-insp-w, var(--v-insp-base))");
    expect(decl(frame, "min-width")).toBe("280px");
    expect(decl(frame, "max-width")).toBe("420px");
  });

  it("below 1440 (1280 to 1439, and 1024 to 1279 under it): inspector 280 px, rail panel 248 px, one value each", () => {
    const pan = rules(block(rail, BELOW_1440));
    expect([...pan.keys()]).toEqual([".v-pan"]);
    expect(decl(pan.get(".v-pan")!, "--v-pan-base")).toBe("248px");
    const frame = rules(block(insp, BELOW_1440));
    expect([...frame.keys()]).toEqual([".v-insp"]);
    expect(decl(frame.get(".v-insp")!, "--v-insp-base")).toBe("280px");
    // One breakpoint, the same media query in both files: no other width query decides a side region's width.
    for (const src of [rail, insp]) expect(src.match(/@media \([a-z-]*width/g)).toEqual(["@media (max-width"]);
  });

  it("1024 to 1279: the composer input shrinks to no less than 280 px, and the composer is not centred on the window", () => {
    const cm = ruleOf(composer);
    expect(decl(cm(".v-in"), "min-width")).toBe("280px");
    // The editor centres the composer on the canvas area between open panels (E02 Geometry); the kit never pins it
    // to the viewport.
    expect(composer).not.toMatch(/position:\s*fixed/);
    expect(composer).not.toMatch(/left:\s*50%/);
  });

  it("1024 to 1279: Share folds into the people island's overflow menu, a .v-menu under the island from its right edge", () => {
    const shell = read("shell.css");
    const more = ruleOf(shell)(".v-menu--more");
    expect(decl(more, "position")).toBe("absolute");
    expect(decl(more, "right")).toBe("12px");
    expect(decl(more, "top")).toBe("60px");
    expect(decl(more, "width")).toBe("220px");
    expect(decl(ruleOf(shell)(".v-menu--more .v-li svg"), "width")).toBe("14px");
    // It opens like the zoom menu, and only without reduced motion.
    const noPref = rules(block(shell, "@media (prefers-reduced-motion: no-preference) {"));
    expect(decl(noPref.get(".v-menu--more") ?? "", "animation")).toBe("v-open var(--dur-1) var(--ease-out)");
  });

  it("height under 760: the inspector's folding header and the runs tray's 50% cap are in the kit", () => {
    const sh = ruleOf(insp)("button.v-sh");
    // a 29 px hit target: 17 px of line plus 6 px padding above and below
    expect(decl(sh, "padding")).toBe("6px 8px");
    expect(insp).toMatch(/\.v-sec:has\(> \.v-sh\[aria-expanded="false"\]\) > :not\(\.v-sh\) \{ display: none; \}/);
    const tray = rules(block(read("runs.css"), "@media (max-height: 759px) {")).get(".v-tray");
    expect(decl(tray ?? "", "max-height")).toBe("min(50vh, var(--available-height, 50vh))");
  });
});

describe("SY-2 targets, focus and reduced motion", () => {
  it("targets: 32 px in islands and the rail, 28 px in panels, never under 24 px", () => {
    const shell = ruleOf(read("shell.css"));
    for (const sel of [".v-ib", ".v-tb", ".v-mark"]) expect(px(decl(shell(sel), "height")), sel).toBe(32);
    expect(px(decl(ruleOf(insp)(".v-f"), "height"))).toBe(28);
    expect(decl(ruleOf(read("menu.css"))(".v-li"), "height")).toBe("var(--row)");
    expect(read("tokens.css")).toMatch(/--row:\s*28px;/);
    // Under 24 px drawn, a 24 px hit area: the scope chip (22 + 2 + 2), a header's action (20 + 2 + 2), the switch
    // (16 + 4 + 4), the lock (16 + 4 + 4)
    const ins = ruleOf(insp);
    expect(decl(ins(":is(button.v-scope, .v-sh button.n)::before"), "inset")).toBe("-2px 0");
    expect(decl(ins("button.v-scope, .v-sh button.n"), "position")).toBe("relative");
    expect(decl(ins(".v-tg::before"), "inset")).toBe("-4px");
    expect(decl(ins(".v-tg"), "height")).toBe("16px");
    expect(decl(ruleOf(rail)(".v-lock::before"), "inset")).toBe("-4px");
  });

  it("the five landmarks, in F6 order, carry the markup E14 lists in the chrome fixture the editor copies", () => {
    const html = readFileSync(join(kit, "test", "fixtures", "chrome.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
    const order = [
      '<header aria-label="Islands">',
      '<nav class="v-dock" aria-label="Panels">',
      '<main aria-label="Canvas">',
      '<aside class="v-insp" aria-label="Inspector"',
      '<section class="v-comp" aria-label="Composer">',
    ];
    const at = order.map((tag) => html.indexOf(tag));
    for (const [i, tag] of order.entries()) expect(at[i], tag).toBeGreaterThanOrEqual(0);
    // DOM order is the F6 order
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toMatch(/<ul class="frames" role="list" aria-label="Screens">/);
  });

  it("focus ring: chrome only; the canvas and the overlay draw no :focus-visible ring (selection is the focus there)", () => {
    for (const file of ["canvas.css", "overlay.css"]) expect(read(file), file).not.toMatch(/:focus-visible/);
  });

  it("reduced motion keeps every state: no reduce block hides a thing or moves it", () => {
    const files = readdirSync(kit).filter((f) => f.endsWith(".css"));
    // Keyframes that move (a transform in any step), across the kit
    const moving = new Set<string>();
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) if (/transform/.test(block(src.slice(m.index), m[0]))) moving.add(m[1]!);
    }
    let seen = 0;
    for (const file of files) {
      for (const body of blocks(read(file), "@media (prefers-reduced-motion: reduce) {")) {
        seen++;
        expect(body, file).not.toMatch(/display:\s*none/);
        expect(body, file).not.toMatch(/(?:^|[;{\s])opacity:\s*0\s*[;}]/);
        expect(body, file).not.toMatch(/visibility:\s*hidden/);
        expect(body, file).not.toMatch(/transition[^;]*transform/);
        for (const m of body.matchAll(/animation(?:-name)?:\s*([^;]+);/g)) {
          for (const name of m[1]!.split(/[\s,]+/)) expect(moving.has(name), `${file}: ${name} moves under reduced motion`).toBe(false);
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
    // An animation outside any media block runs under reduced motion too: none of those may move.
    for (const file of files) {
      for (const [sel, body] of rules(read(file))) {
        for (const m of body.matchAll(/animation(?:-name)?:\s*([^;]+);/g)) {
          for (const name of m[1]!.split(/[\s,]+/)) expect(moving.has(name), `${file} ${sel}: ${name} moves outside no-preference`).toBe(false);
        }
      }
    }
  });
});

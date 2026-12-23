// The canvas at every zoom (#769): @inspa/kit/surface.css draws the master doc's E03 SH-1 ground (one flat --canvas and
// a 1 px dot grid at 9% ink that thins by zoom band), SH-3's three frame looks (block, tile, live) with the overlay each
// allows, the 120 ms tile-to-live crossfade and the 300 ms skeleton wait, SH-6's fly-in and app-stopped snapshots, and
// FR-15's reduced-motion crossfade; @inspa/kit/surface sets the bands and FLIPs Arrange by flow on spring.camera.
// Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { spring } from "../motion.js";
import { arrange, flyIn, setCamera, zoomBands } from "../surface.js";
import { block, decl, kit, read, ruleOf, tokenProblems } from "./css.ts";

const css = read("surface.css");
const rule = ruleOf(css);
const noPref = block(css, "@media (prefers-reduced-motion: no-preference) {");
const reduce = block(css, "@media (prefers-reduced-motion: reduce) {");

describe("@inspa/kit canvas surface and level of detail (#769)", () => {
  it("is a public export of the kit, CSS and script, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, unknown>; files: string[] };
    expect(pkg.exports["./surface.css"]).toBe("./surface.css");
    expect(pkg.exports["./surface"]).toEqual({ types: "./surface.d.ts", default: "./surface.js" });
    for (const f of ["surface.css", "surface.js", "surface.d.ts"]) expect(pkg.files).toContain(f);
  });

  it("SH-1: one flat --canvas with a 1 px dot of 9% ink, never a wash, texture or logo", () => {
    const s = rule(".k-surface");
    expect(decl(s, "background-color")).toBe("var(--canvas)");
    expect(decl(s, "--k-dot")).toBe("color-mix(in srgb, var(--ink) 9%, transparent)");
    // The only image is the dot: a 1 px disc (0.5 px radius solid, gone by 1 px) of --k-dot.
    expect(decl(s, "background-image")).toBe("radial-gradient(circle, var(--k-dot) 0 0.5px, transparent 1px)");
    expect(css).not.toMatch(/linear-gradient|conic-gradient|url\(/);
  });

  it("SH-1: the grid is 20 canvas px at >= 50%, 40 px from 25% to 50%, none below 25%, and follows the camera", () => {
    expect(decl(rule('.k-surface[data-grid="20"]'), "--k-grid")).toBe("20px");
    expect(decl(rule('.k-surface[data-grid="40"]'), "--k-grid")).toBe("40px");
    expect(decl(rule('.k-surface[data-grid="off"]'), "background-image")).toBe("none");
    const s = rule(".k-surface");
    expect(decl(s, "background-size")).toBe("calc(var(--k-grid) * var(--k-zoom, 1)) calc(var(--k-grid) * var(--k-zoom, 1))");
    expect(decl(s, "background-position")).toContain("var(--k-pan-x, 0px)");
    expect(decl(s, "background-position")).toContain("var(--k-pan-y, 0px)");
    const bands: [number, string][] = [
      [4, "20"],
      [1, "20"],
      [0.5, "20"],
      [0.49, "40"],
      [0.25, "40"],
      [0.249, "off"],
      [0.1, "off"],
      [0.04, "off"],
    ];
    for (const [zoom, grid] of bands) expect(zoomBands(zoom).grid, `grid at ${zoom}`).toBe(grid);
  });

  it("SH-3: block below 15%, snapshot tile from 15 to 40%, live at 40% and up", () => {
    const bands: [number, string][] = [
      [0.04, "block"],
      [0.149, "block"],
      [0.15, "tile"],
      [0.25, "tile"],
      [0.399, "tile"],
      [0.4, "live"],
      [1, "live"],
    ];
    for (const [zoom, lod] of bands) expect(zoomBands(zoom).lod, `lod at ${zoom}`).toBe(lod);
    // Block: a --white block, the name centred at screen size in the app's ink; nothing else shows.
    const b = rule(".k-lod-block");
    expect(decl(b, "background")).toBe("var(--white)");
    expect(decl(b, "justify-content")).toBe("center");
    expect(decl(b, "align-items")).toBe("center");
    expect(decl(b, "font")).toContain("calc(13 * var(--k-px))");
    expect(decl(rule('.k-surface[data-lod="block"] .k-lod > .k-lod-block'), "display")).toBe("flex");
    expect(
      decl(
        rule(
          '.k-surface[data-lod="block"] .k-lod > :is(.k-lod-tile, .k-lod-live, .k-lod-skel),\n.k-surface[data-lod="block"] .k-lod::after'.replace(/\s+/g, " "),
        ),
        "display",
      ),
    ).toBe("none");
    // Tile: never the live layer.
    expect(css).toMatch(
      /\.k-surface\[data-lod="tile"\] \.k-lod > \.k-lod-live,\s*\.k-surface\[data-lod="tile"\] \.k-lod:has\(> \.k-lod-tile\)::after \{ display: none; \}/,
    );
  });

  it("SH-3 overlay: none below 15% but a frame selection; frame level only from 15 to 40%", () => {
    const hidden = [...css.matchAll(/([^{}]+)\{ display: none; \}/g)].map((m) => m[1]!.replace(/\s+/g, " ").trim()).join(",");
    for (const sel of [
      '.k-surface[data-lod="block"] :is(.k-hover, .k-measure, .k-pad, .k-selchip, .k-state, .k-pin, .k-agentchip)',
      '.k-surface[data-lod="block"] .k-sel:not(.k-sel--frame)',
      '.k-surface[data-lod="tile"] :is(.k-hover, .k-measure, .k-pad)',
      '.k-surface[data-lod="tile"] .k-sel:not(.k-sel--frame)',
      '.k-surface[data-lod="tile"] .k-selchip:not(.k-selchip--frame)',
      '.k-surface[data-lod="block"] :is(.v-cl, .v-stepn)',
    ]) {
      expect(hidden, sel).toContain(sel);
    }
  });

  it("SH-3: snapshot to live is a 120 ms linear crossfade over the tile, the skeleton waits 300 ms, never white", () => {
    expect(decl(rule(".k-lod-live"), "opacity")).toBe("0");
    expect(decl(rule(".k-lod[data-ready] > .k-lod-live"), "opacity")).toBe("1");
    // The live layer sits over the tile (later in the frame, same box), so the tile shows until it has faded in.
    expect(decl(rule(":where(.k-lod) > :is(.k-lod-block, .k-lod-tile, .k-lod-live, .k-lod-skel)"), "inset")).toBe("0");
    expect(noPref).toContain(".k-lod > .k-lod-live { transition: opacity var(--dur-fade) linear; }");
    // Reduced motion keeps the crossfade: it is a fade, not a movement.
    expect(reduce).toContain(".k-lod > .k-lod-live { transition: opacity var(--dur-fade) linear; }");
    // No picture yet: the frame's last colour, never --white unless that is its colour; shown only after 300 ms.
    expect(decl(rule(".k-lod:not([data-ready]):not(:has(> .k-lod-tile))::after"), "background")).toBe("var(--k-last, var(--white))");
    expect(noPref).toContain("animation: k-lod-fade var(--dur-fade) linear 300ms backwards;");
    expect(noPref).toContain(".k-lod:not([data-ready]):not(:has(> .k-lod-tile)) > .k-lod-skel { animation: k-lod-fade");
    // The frame's own ground is its last colour (over frame.css's --white), clear while it waits: never white.
    expect(decl(rule(".k-lod"), "background")).toBe("var(--k-last, var(--white))");
    expect(decl(rule(".k-lod:not([data-ready]):not(:has(> .k-lod-tile))"), "background")).toBe("transparent");
    // The skeleton slot (canvas.css .k-skel bars) shows only while a frame with no tile waits.
    expect(decl(rule(".k-lod-skel"), "display")).toBe("none");
    expect(decl(rule(".k-lod:not([data-ready]):not(:has(> .k-lod-tile)) > .k-lod-skel"), "display")).toBe("block");
    // Zooming from the tile band into live crossfades too.
    expect(block(css, "@starting-style {")).toContain(".k-lod[data-ready] > .k-lod-live { opacity: 0; }");
  });

  it("SH-6: screens fly in one by one, rise 8 px and fade, 220 ms each, 40 ms apart; still under reduced motion", () => {
    expect(noPref).toContain(".k-fly-in { animation: k-fly var(--dur-3) var(--ease-out) calc(var(--k-i, 0) * var(--stagger, 40ms)) both; }");
    expect(css).toContain("@keyframes k-fly { from { opacity: 0; transform: translateY(8px); } }");
    expect(reduce).not.toContain("k-fly-in");
    const els = [0, 1, 2].map(() => fakeEl());
    flyIn(els as unknown as HTMLElement[], 3);
    expect(els.map((e) => e.props.get("--k-i"))).toEqual(["3", "4", "5"]);
    expect(els.every((e) => e.classes.has("k-fly-in"))).toBe(true);
  });

  it("SH-6 app stopped: the 60% snapshots (shell.css .v-stopped) never show the live layer", () => {
    expect(decl(read("shell.css").match(/\.v-stopped \{([^}]*)\}/)![0], "opacity")).toBe("0.6");
    expect(css).toMatch(/\.v-stopped \.k-lod > \.k-lod-live,\s*\.k-lod\.v-stopped > \.k-lod-live \{ display: none; \}/);
  });

  it("only moves transform and opacity, and every movement is inside no-preference", () => {
    const outside = css.replace(noPref, "").replace(reduce, "");
    expect(outside).not.toMatch(/(?:^|[;{\s])(animation|transition)\s*:/);
    for (const m of css.matchAll(/transition:\s*([^;]+);/g)) expect(m[1]).toMatch(/^opacity /);
    for (const kf of ["k-fly", "k-lod-fade"]) {
      const body = block(css, `@keyframes ${kf} {`);
      for (const prop of body.matchAll(/([\w-]+)\s*:/g)) expect(["opacity", "transform"]).toContain(prop[1]);
    }
    // Reduced motion: Arrange by flow crossfades in place.
    expect(reduce).toContain(".k-arranging { animation: k-lod-fade var(--dur-fade) linear both; }");
  });

  it("colours are inspa tokens only (light and .e-dark), and lengths drawn on frames are in --k-px", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(tokenProblems(css, ["--k-px", "--k-zoom", "--k-dot", "--k-grid", "--k-pan-x", "--k-pan-y", "--k-last", "--k-i"])).toEqual([]);
    expect(decl(rule(".k-surface"), "--k-px")).toBe("calc(1px / var(--k-zoom, 1))");
    expect(decl(rule(".k-lod-block"), "padding")).toBe("0 calc(6 * var(--k-px))");
    expect(decl(rule(".k-lod-block > span"), "text-overflow")).toBe("ellipsis");
  });

  it("setCamera writes the zoom and pan every call, the bands only when they change", () => {
    const s = fakeEl();
    let writes = 0;
    const dataset: Record<string, string> = {};
    const el = {
      style: s.style,
      dataset: new Proxy(dataset, {
        set(t, k: string, v: string) {
          writes++;
          t[k] = v;
          return true;
        },
      }),
    } as unknown as HTMLElement;
    setCamera(el, { zoom: 1, x: 10, y: -4 });
    expect(s.props.get("--k-zoom")).toBe("1");
    expect(s.props.get("--k-pan-x")).toBe("10px");
    expect(s.props.get("--k-pan-y")).toBe("-4px");
    expect(dataset).toEqual({ grid: "20", lod: "live" });
    expect(writes).toBe(2);
    setCamera(el, { zoom: 0.9 });
    setCamera(el, { zoom: 0.6 });
    expect(writes).toBe(2);
    setCamera(el, { zoom: 0.3 });
    expect(dataset).toEqual({ grid: "40", lod: "tile" });
    setCamera(el, { zoom: 0.1 });
    expect(dataset).toEqual({ grid: "off", lod: "block" });
    expect(writes).toBe(6);
  });

  describe("arrange (FR-15 Arrange by flow)", () => {
    it("measures, places, then FLIPs each moved frame on spring.camera, interruptibly", () => {
      const a = fakeEl({ left: 0, top: 0 });
      const b = fakeEl({ left: 400, top: 0 });
      const moves = arrange([a, b] as unknown as HTMLElement[], () => {
        a.rect = { ...a.rect, left: 800, top: 300 };
      });
      // Only a moved.
      expect(moves).toHaveLength(1);
      expect(a.calls).toHaveLength(1);
      expect(b.calls).toHaveLength(0);
      const first = a.calls[0]!;
      expect(first.keyframes[0]!.transform).toBe("translate(-800px, -300px) scale(1, 1)");
      expect(first.keyframes.at(-1)!.transform).toBe("translate(0px, 0px) scale(1, 1)");
      // spring.camera (260 / 32) settles slower than spring.pick: its frame count matches a camera sample.
      expect(spring.camera).toEqual({ stiffness: 260, damping: 32 });
      // Interrupt mid-flight: the first move is cancelled and the second starts from wherever the frame is.
      a.rect = { ...a.rect, left: 500, top: 150 };
      arrange([a] as unknown as HTMLElement[], () => {
        a.rect = { ...a.rect, left: 0, top: 0 };
      });
      expect(first.cancelled).toBe(true);
      expect(a.calls[1]!.keyframes[0]!.transform).toBe("translate(500px, 150px) scale(1, 1)");
    });

    it("under reduced motion nothing travels: each moved frame crossfades in at its new place", () => {
      const a = fakeEl({ left: 0, top: 0 }, true);
      const b = fakeEl({ left: 400, top: 0 }, true);
      const moves = arrange([a, b] as unknown as HTMLElement[], () => {
        a.rect = { ...a.rect, left: 800 };
      });
      expect(moves).toEqual([]);
      expect(a.calls).toHaveLength(0);
      expect(a.classes.has("k-arranging")).toBe(true);
      expect(b.classes.has("k-arranging")).toBe(false);
      a.fire("animationend");
      expect(a.classes.has("k-arranging")).toBe(false);
    });
  });
});

type Rect = { left: number; top: number; width: number; height: number };
type Call = { keyframes: Keyframe[]; cancelled: boolean };
function fakeEl(at: Partial<Rect> = {}, reduce = false) {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  const calls: Call[] = [];
  const listeners = new Map<string, () => void>();
  const el = {
    props,
    classes,
    calls,
    rect: { left: 0, top: 0, width: 200, height: 120, ...at } as Rect,
    offsetWidth: 200,
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: reduce }) } },
    style: { setProperty: (k: string, v: string) => void props.set(k, v) },
    classList: { add: (c: string) => void classes.add(c), remove: (c: string) => void classes.delete(c) },
    addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn),
    fire: (type: string) => listeners.get(type)?.(),
    getBoundingClientRect() {
      return el.rect;
    },
    animate(keyframes: Keyframe[]) {
      const call = { keyframes, cancelled: false };
      calls.push(call);
      return { cancel: () => void (call.cancelled = true) };
    },
  };
  return el;
}

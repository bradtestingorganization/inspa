// Motion tokens and micro-interactions (#744): the tokens exist with their values, reduced motion
// zeroes them, every animation is wrapped in `prefers-reduced-motion: no-preference`, and only
// transform and opacity ever animate (nothing that re-lays out).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssFiles, INK_AREAS, INK_V8_AREAS, readCss } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = readCss("tokens.css").replace(/\/\*[\s\S]*?\*\//g, "");
const motion = read("motion.css");
const styles = read("styles.css");

/** The body of the first `@media <query> { ... }` block, matched by brace depth. */
function mediaBlock(css: string, query: string): string {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

const decl = (css: string, name: string) => css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]?.trim();

describe("motion tokens (#744, docs/polish.md #21)", () => {
  it("defines the polish durations and easings on :root", () => {
    expect(decl(tokens, "--dur-instant")).toBe("0ms");
    expect(decl(tokens, "--dur-1")).toBe("80ms");
    expect(decl(tokens, "--dur-2")).toBe("140ms");
    expect(decl(tokens, "--dur-3")).toBe("220ms");
    expect(decl(tokens, "--dur-4")).toBe("320ms");
    expect(decl(tokens, "--dur-settle")).toBe("600ms");
    expect(decl(tokens, "--ease-out")).toBe("cubic-bezier(0.2, 0.8, 0.2, 1)");
    expect(decl(tokens, "--ease-in-out")).toBe("cubic-bezier(0.65, 0, 0.35, 1)");
    expect(decl(tokens, "--ease-exit")).toBe("cubic-bezier(0.4, 0, 1, 1)");
  });

  it("keeps the Ink motion names as aliases in the one easing family (no bounce)", () => {
    expect(decl(tokens, "--dur-fast")).toBe("var(--dur-2)");
    expect(decl(tokens, "--dur-base")).toBe("var(--dur-3)");
    for (const ease of ["--ease", "--ease-standard", "--ease-emphasized", "--ease-spring"]) {
      expect(decl(tokens, ease), ease).toBe("var(--ease-out)");
    }
  });

  it("collapses every duration to 0 under prefers-reduced-motion", () => {
    const reduce = mediaBlock(tokens, "(prefers-reduced-motion: reduce)");
    for (const d of ["--dur-1", "--dur-2", "--dur-3", "--dur-4", "--dur-settle"]) expect(decl(reduce, d), d).toBe("0ms");
  });

  // cssFiles() lists only src/*.css; the launcher's stagger sat in src/launcher/ and kept Ink's 80ms --dur-instant
  // after it became 0ms (#21). These walk every stylesheet under src, nested ones included.
  const allCss = (dir = here): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === "node_modules" ? [] : allCss(join(dir, e.name))) : e.name.endsWith(".css") ? [join(dir, e.name)] : [],
    );
  const sheets = allCss().map((f) => ({ file: relative(here, f), css: readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

  it("every motion token a stylesheet reads is defined in tokens.css (none removed or renamed under it)", () => {
    expect(sheets.some((s) => s.file === join("launcher", "launcher.css"))).toBe(true);
    for (const { file, css } of sheets) {
      for (const [, name] of css.matchAll(/var\((--(?:dur|ease)-[\w-]+)/g)) {
        expect(decl(tokens, name!), `${file}: ${name}`).toBeDefined();
      }
    }
  });

  it("never scales --dur-instant: it is 0ms, so a calc() of it is always 0 (Ink's 80ms is --dur-1)", () => {
    for (const { file, css } of sheets) {
      for (const m of css.matchAll(/calc\(([^;{}]*)\)/g)) expect(m[1], `${file}: calc(${m[1]})`).not.toMatch(/--dur-instant/);
      for (const m of css.matchAll(/(animation|transition)(-delay|-duration)?\s*:\s*([^;]+);/g)) {
        expect(m[3], `${file}: ${m[0]}`).not.toMatch(/--dur-instant/);
      }
    }
  });

  it("styles.css loads motion.css", () => {
    expect(styles).toContain('@import "./motion.css";');
  });
});

describe("micro-interactions (#744)", () => {
  const animated = mediaBlock(motion, "(prefers-reduced-motion: no-preference)");

  it("only animates inside prefers-reduced-motion: no-preference", () => {
    expect(animated).not.toBe("");
    const outside = motion.replace(animated, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
  });

  it("covers panels, popovers, dialogs, toasts and the Hand off success shimmer", () => {
    for (const sel of [".ip-compare-backdrop", ".ip-compare", ".ip-palette", ".ip-audit", ".ip-flows-panel", ".ip-mention", ".ip-status[data-state=\"done\"]", ".ip-board-status"]) {
      expect(animated).toContain(sel);
    }
    expect(animated).toMatch(/\.ip-sheet-result:has\(\[data-testid="pr-url"\]\)::after[\s\S]*animation:\s*ip-shimmer/);
    expect(tokens).toMatch(/--ip-shimmer:\s*linear-gradient/);
  });

  it("uses the motion tokens, not literal times", () => {
    for (const m of animated.matchAll(/animation\s*:\s*([^;]+);/g)) {
      expect(m[1]).toMatch(/var\(--dur-/);
      expect(m[1]).toMatch(/var\(--ease-/);
      expect(m[1]).not.toMatch(/\d(ms|s)\b/);
    }
    // Every packages/ui/src/*.css, found rather than listed.
    for (const css of cssFiles().map(read)) {
      for (const m of css.matchAll(/transition\s*:\s*([^;]+);/g)) expect(m[1]).not.toMatch(/\d(ms|s)\b/);
    }
  });

  it("keyframes move only transform and opacity", () => {
    const frames = [...motion.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]!);
    expect(frames.length).toBeGreaterThanOrEqual(5);
    for (const body of frames) {
      for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(prop);
    }
  });
});

/** Every stylesheet under src (nested ones included), comments stripped, as paths relative to src. */
const everySheet = (dir = here): { file: string; css: string }[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? e.name === "node_modules"
        ? []
        : everySheet(join(dir, e.name))
      : e.name.endsWith(".css")
        ? [{ file: relative(here, join(dir, e.name)), css: readFileSync(join(dir, e.name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }]
        : [],
  );

// The motion pass (#25): select, menus, dialogs and toasts, against docs/polish.md's "Every moment" table.
describe("motion pass: menus, dialogs, toasts (#25, docs/polish.md)", () => {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /** The declarations of the rule whose selector is exactly `sel` in `css`. */
  const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|[}\\s;])${esc(sel)}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const keyframes = (css: string, name: string) => css.match(new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?\\})\\s*\\}`))?.[1] ?? "";
  const animated = mediaBlock(motion, "(prefers-reduced-motion: no-preference)");
  const inkV8Css = read("canvas-motion.css");
  const inkV8 = mediaBlock(inkV8Css.slice(inkV8Css.indexOf(".ip-palette.ip-omni {")), "(prefers-reduced-motion: no-preference)");

  it("menus and popovers scale .97→1 and fade in 80 ms, ease-out, from the trigger's corner", () => {
    expect(keyframes(motion, "ip-menu-popin")).toMatch(/from\s*\{\s*opacity:\s*0;\s*transform:\s*scale\(0\.97\);\s*\}/);
    const menu = rule(inkV8, ".ip-menu[data-open] > .ip-menu-pop");
    expect(decl(menu, "animation")).toBe("ip-menu-popin var(--dur-1) var(--ease-out) both");
    expect(decl(menu, "transform-origin")).toBe("top left");
    expect(decl(rule(inkV8, '.ip-menu[data-open] > .ip-menu-pop[data-align="end"]'), "transform-origin")).toBe("top right");
    expect(decl(rule(inkV8, ".ip-dock .ip-menu[data-open] > .ip-menu-pop"), "transform-origin")).toBe("bottom left");
    // Anchored popovers (audit, eyedropper and friends, @ mentions) share the menus' keyframes, each from its anchor corner.
    expect(decl(rule(animated, ".ip-audit, .ip-eye, .ip-mention"), "animation")).toBe("ip-menu-popin var(--dur-1) var(--ease-out) both");
    expect(decl(rule(animated, ".ip-audit"), "transform-origin")).toBe("top right");
    expect(decl(rule(animated, ".ip-eye, .ip-replace, .ip-swap, .ip-cm"), "transform-origin")).toBe("top left");
    expect(animated).toMatch(/\}\s*\.ip-mention\s*\{\s*transform-origin:\s*bottom left;\s*\}/);
    expect(keyframes(motion, "ip-pop-in")).toBe("");
    expect(decl(rule(mediaBlock(read("element-bar.css"), "(prefers-reduced-motion: no-preference)"), ".ip-ebar"), "animation")).toBe("ip-menu-popin var(--dur-1) var(--ease-out) both");
    // The kit's Base UI popups (Menu, Select, Popover): 80 ms in, 60 ms out, none when one of a group is already open.
    expect(decl(rule(animated, ".ip-kit-popup"), "transition")).toBe("opacity var(--dur-1) var(--ease-out), transform var(--dur-1) var(--ease-out)");
    expect(decl(rule(animated, ".ip-kit-popup[data-ending-style]"), "transition-duration")).toBe("calc(var(--dur-1) * 0.75)");
    expect(animated).toMatch(/:is\(\.ip-kit-popup, \.ip-kit-tooltip\)\[data-instant\]\s*\{\s*transition:\s*none;/);
  });

  it("dialogs rise 8 px and fade in 220 ms, ease-out, with the backdrop; kit dialogs close in 140 ms", () => {
    expect(keyframes(motion, "ip-dialog-in")).toMatch(/from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(8px\);\s*\}/);
    expect(decl(rule(animated, ".ip-compare, .ip-palette"), "animation")).toBe("ip-dialog-in var(--dur-3) var(--ease-out) both");
    expect(decl(rule(animated, ".ip-compare-backdrop"), "animation")).toBe("ip-fade-in var(--dur-3) var(--ease-out) both");
    expect(decl(rule(animated, ".ip-kit-dialog"), "transition")).toBe("opacity var(--dur-3) var(--ease-out), transform var(--dur-3) var(--ease-out)");
    expect(decl(rule(animated, ".ip-kit-dialog[data-ending-style]"), "transition-duration")).toBe("var(--dur-2)");
    expect(decl(rule(animated, ".ip-kit-backdrop"), "transition")).toBe("opacity var(--dur-3) var(--ease-out)");
    expect(decl(rule(animated, ".ip-kit-backdrop[data-ending-style]"), "transition-duration")).toBe("var(--dur-2)");
  });

  it("toasts rise 12 px and fade in 220 ms, ease-out", () => {
    expect(keyframes(motion, "ip-toast-in")).toMatch(/from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(12px\);\s*\}/);
    for (const sel of ['.ip-status[data-state="done"], .ip-status[data-state="error"]', ".ip-board-status:not(:empty)"]) {
      expect(decl(rule(animated, sel), "animation"), sel).toBe("ip-toast-in var(--dur-3) var(--ease-out) both");
    }
    expect(decl(rule(read("change-undo.css"), ".ip-change-toast"), "animation")).toBe("ip-toast-in var(--dur-3) var(--ease-out) both");
  });

  it("the kit Toast (#221) animates only transform and opacity, on the motion tokens, and is still under reduced motion", () => {
    expect(decl(rule(animated, ".ip-kit-toast"), "animation")).toBe("ip-toast-in var(--dur-3) var(--ease-out) both");
    const frames = keyframes(motion, "ip-toast-in");
    expect([...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1])).toEqual(["opacity", "transform", "opacity", "transform"]);
    // Outside the no-preference block nothing animates or transitions the toast, so reduced motion keeps it still.
    const kit = read("kit.css");
    for (const m of kit.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (m[1]!.includes(".ip-kit-toast")) expect(m[2], m[1]!.trim()).not.toMatch(/(animation|transition)\s*:/);
    }
    expect(motion.replace(mediaBlock(motion, "(prefers-reduced-motion: no-preference)"), "")).not.toMatch(/\.ip-kit-toast/);
  });

  it("each keyframes name is defined once across the editor's stylesheets", () => {
    const seen = new Map<string, string>();
    for (const { file, css } of everySheet()) {
      for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
        expect(seen.get(name!), `${name} in ${file} and ${seen.get(name!)}`).toBeUndefined();
        seen.set(name!, file);
      }
    }
  });

  // Nothing animates layout. These are the transitions and keyframes that still move a layout property; the list only
  // shrinks (the dock's fold and the agent-landed sweep are their own slices, written down on #25).
  const LAYOUT = /^(width|height|min-width|min-height|max-width|max-height|top|left|right|bottom|inset|margin[\w-]*|padding[\w-]*|flex[\w-]*|gap)$/;
  const KNOWN = ["dock-open.css transition max-width", "dock-open.css transition width", "dock-open.css transition min-height", "spark.css @keyframes ip-land-sweep left"];
  it("no new transition or keyframes moves a layout property (width, height, top, left, margin, ...)", () => {
    const found = new Set<string>();
    for (const { file, css } of everySheet()) {
      for (const [, value] of css.matchAll(/(?:^|[;{\s])transition(?:-property)?\s*:\s*([^;}]+)/g)) {
        for (const part of value!.split(",")) {
          const prop = part.trim().split(/\s+/)[0]!;
          if (LAYOUT.test(prop) || prop === "all") found.add(`${file} transition ${prop}`);
        }
      }
      for (const [, name, body] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g)) {
        for (const [, prop] of body!.matchAll(/([a-z-]+)\s*:/g)) if (LAYOUT.test(prop!)) found.add(`${file} @keyframes ${name} ${prop}`);
      }
    }
    expect([...found].sort()).toEqual([...KNOWN].sort());
  });
});

// The omnibar's reveal and the agent-landed sweep (#25): motion-moments.css loads after the Ink sheets (the area files
// ink.css and ink-v8.css were split into, #26) and replaces their clip-path reveal (380 ms, literal curve) and their `left` sweep (900 ms) with transform and opacity on tokens.
describe("motion pass: omnibar and agent lands (#25, docs/polish.md)", () => {
  const moments = read("motion-moments.css");
  const animated = mediaBlock(moments, "(prefers-reduced-motion: no-preference)");
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|[}\\s;])${esc(sel)}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const imports = [...styles.matchAll(/@import\s+"\.\/([\w-]+\.css)";/g)].map((m) => m[1]!);

  it("loads after the ink.css and ink-v8.css area files, so it wins where its selectors tie with theirs", () => {
    const at = imports.indexOf("motion-moments.css");
    for (const area of [...INK_AREAS, ...INK_V8_AREAS]) {
      expect(imports, area).toContain(area);
      expect(at, area).toBeGreaterThan(imports.indexOf(area));
    }
    // The rules it overrides have exactly these selectors, so specificity ties and the import order decides.
    // ink-v8.css's two moved to its area files, canvas-motion.css and dock-open.css (#26).
    expect(read("canvas-motion.css")).toMatch(/\.ip-palette\.ip-omni\s*\{\s*animation:/);
    expect(read("dock-open.css")).toMatch(/\.ip-dock-ask:not\(\[hidden\]\)\s*\{\s*animation:/);
    // The land sweep moved from ink.css to its area file, spark.css (#26).
    expect(read("spark.css")).toMatch(/\.ip-land-sweep::after\s*\{\s*animation:/);
  });

  it("only animates inside prefers-reduced-motion: no-preference, on the motion tokens", () => {
    expect(animated).not.toBe("");
    expect(moments.replace(animated, "")).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
    for (const m of animated.matchAll(/animation\s*:\s*([^;]+);/g)) {
      expect(m[1]).toMatch(/var\(--dur-/);
      expect(m[1]).toMatch(/var\(--ease-/);
      expect(m[1]).not.toMatch(/\d(ms|s)\b/);
    }
  });

  it("the omnibar and the Ask tray rise 8 px and fade in 220 ms, ease-out, like every dialog", () => {
    expect(decl(rule(animated, ".ip-palette.ip-omni, .ip-dock-ask:not([hidden])"), "animation")).toBe("ip-dialog-in var(--dur-3) var(--ease-out) both");
  });

  it("the agent-landed sweep crosses the frame in 600 ms, ease-out, on transform", () => {
    expect(decl(rule(animated, ".ip-land-sweep::after"), "animation")).toBe("ip-land-pass var(--dur-settle) var(--ease-out) forwards");
    const frames = [...moments.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g)];
    expect(frames.map((m) => m[1])).toEqual(["ip-land-pass"]);
    for (const [, , body] of frames) {
      for (const [, prop] of body!.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(prop);
    }
    // The band is 40% of the frame wide and starts at left -40%: 375% of its own width lands it at left 110%.
    expect(moments).toMatch(/to\s*\{\s*transform:\s*translateX\(375%\);\s*\}/);
    const band = rule(read("spark.css"), ".ip-land-sweep::after");
    expect(decl(band, "left")).toBe("-40%");
    expect(decl(band, "width")).toBe("40%");
  });
});

describe("motion.ts one-offs (#25)", () => {
  it("DUR and EASE are the motion tokens of tokens.css", async () => {
    const { DUR, EASE } = await import("./motion.js");
    for (const [k, ms] of Object.entries(DUR)) expect(decl(tokens, `--dur-${k}`), k).toBe(`${ms}ms`);
    expect(decl(tokens, "--ease-out")).toBe(EASE.out);
    expect(decl(tokens, "--ease-in-out")).toBe(EASE.inOut);
    expect(decl(tokens, "--ease-exit")).toBe(EASE.exit);
  });

  type Call = { keyframes: Keyframe[]; options: KeyframeAnimationOptions };
  /** Runs `run` with motion allowed and Element.animate recorded (each animation finishes on the next microtask). */
  const withMotion = async (run: (calls: Call[]) => Promise<void>) => {
    const calls: Call[] = [];
    const proto = HTMLElement.prototype as unknown as { animate?: unknown };
    const had = Object.prototype.hasOwnProperty.call(proto, "animate");
    const prev = proto.animate;
    const prevMatch = window.matchMedia;
    proto.animate = function (keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      calls.push({ keyframes, options });
      const anim = { onfinish: null as null | (() => void) };
      queueMicrotask(() => anim.onfinish?.());
      return anim;
    };
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
    try {
      await run(calls);
    } finally {
      if (had) proto.animate = prev;
      else delete proto.animate;
      window.matchMedia = prevMatch;
      document.querySelectorAll(".ip-ghost, .ip-spk").forEach((n) => n.remove());
    }
  };
  const onlyTransformOpacity = (calls: Call[]) => {
    for (const { keyframes } of calls) for (const kf of keyframes) for (const k of Object.keys(kf)) expect(["transform", "opacity", "offset"]).toContain(k);
  };

  it("ghost() keeps the source's size and scales to the target: transform and opacity only, on the in-out curve", async () => {
    const { ghost, EASE } = await import("./motion.js");
    await withMotion(async (calls) => {
      const done = ghost({ x: 10, y: 20, w: 100, h: 50 }, { x: 300, y: 40, w: 50, h: 25 });
      const g = document.querySelector<HTMLElement>(".ip-ghost")!;
      expect(g.style.width).toBe("100px");
      expect(g.style.height).toBe("50px");
      await done;
      expect(calls[0]!.options.easing).toBe(EASE.inOut);
      expect(calls[0]!.keyframes[0]!.transform).toBe("translate(10px,20px) scale(1,1)");
      expect(calls[0]!.keyframes.at(-1)!.transform).toBe("translate(300px,40px) scale(0.5,0.5)");
      onlyTransformOpacity(calls);
    });
  });

  it("ghost() of an empty box does nothing", async () => {
    const { ghost } = await import("./motion.js");
    await withMotion(async (calls) => {
      await ghost({ x: 0, y: 0, w: 0, h: 10 });
      expect(calls).toHaveLength(0);
    });
  });

  it("burst() sparks take 900 ms, ease-out, transform and opacity only", async () => {
    const { burst, BURST_MS, EASE } = await import("./motion.js");
    expect(BURST_MS).toBe(900);
    await withMotion(async (calls) => {
      burst(100, 100, 3);
      expect(calls).toHaveLength(3);
      for (const { options } of calls) expect(options).toMatchObject({ duration: 900, easing: EASE.out });
      onlyTransformOpacity(calls);
    });
  });
});

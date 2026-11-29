/**
 * Retiring the Ink names (#26, part 2). tokens.css section 4 keeps the Ink names (--ip-*) as aliases of the inspa
 * tokens "until components move to the inspa names". INSPA_NAME is every Ink name that has an exact counterpart:
 * same value in every theme and every scope that sets either one, so moving a rule onto the inspa name changes no
 * pixel. The test below proves that from the stylesheets, so a theme that later splits a pair fails here first.
 *
 * Not in the map, on purpose:
 * - no exact counterpart: the type scale (--ip-fs-*, --ip-lh-*), --ip-space-2 / -6, --ip-control-md / -lg,
 *   --ip-panel-*, --ip-hover, the Ink scales;
 * - exact now, not yet in the map: --ip-raise (--paper) and --ip-accent-soft (--sel-soft). Dark pointed them at Ink
 *   scale steps until DS-Dark (#130); they join the map when composer.css, which uses --ip-raise, moves over.
 *   --ip-inverse-* (Present mode sets --ink and --on-ink without them);
 * - a guard reads the Ink name: --ip-accent (ink.test.ts counts it: blue is for selection only), --ip-mono
 *   (mono.test.ts wants a reason for it), --ip-focus-ring* (styles.tokens.test.ts), --ip-z-* and --ip-fs-*
 *   (styles.tokens.test.ts). They move when those guards learn the inspa names (editor lane).
 *
 * ON_INSPA_NAMES lists the stylesheets that use no Ink name from the map. It only grows.
 */
import { describe, expect, it } from "vitest";
import { cssFiles, readCss } from "../test/css.js";

export const INSPA_NAME: Readonly<Record<string, string>> = {
  "--ip-bg": "--paper",
  "--ip-bg-raised": "--raised",
  "--ip-canvas": "--canvas",
  "--ip-fill": "--fill",
  "--ip-fill-hover": "--fill-hover",
  "--ip-fill-pressed": "--fill-on",
  "--ip-border": "--line",
  "--ip-border-strong": "--line-strong",
  "--ip-text": "--ink",
  "--ip-text-2": "--ink-2",
  "--ip-muted": "--muted",
  "--ip-primary": "--ink",
  "--ip-on-primary": "--on-ink",
  "--ip-selected": "--sel-soft",
  "--ip-accent-text": "--sel-text",
  "--ip-agent": "--agent",
  "--ip-spark-1": "--spark-1",
  "--ip-spark-2": "--spark-2",
  "--ip-spark-3": "--spark-3",
  "--ip-ok": "--ok",
  "--ip-ok-soft": "--ok-soft",
  "--ip-warn": "--warn",
  "--ip-warn-soft": "--warn-soft",
  "--ip-danger": "--danger",
  "--ip-danger-soft": "--danger-soft",
  "--ip-note": "--note",
  "--ip-component": "--component",
  "--ip-font": "--sans",
  "--ip-space-4": "--space-4",
  "--ip-space-8": "--space-8",
  "--ip-space-12": "--space-12",
  "--ip-space-16": "--space-16",
  "--ip-space-24": "--space-24",
  "--ip-space-32": "--space-32",
  "--ip-control-sm": "--control-sm",
  "--ip-row": "--row",
  "--ip-radius-sm": "--r-1",
  "--ip-radius-md": "--r-2",
  "--ip-radius-lg": "--r-3",
  "--ip-radius-xl": "--r-4",
  "--ip-radius-full": "--r-pill",
  "--ip-shadow-sm": "--sh-1",
  "--ip-shadow-md": "--sh-2",
  "--ip-shadow-lg": "--sh-3",
};

/** The stylesheets that moved onto the inspa names (#26). Only ever grows. */
export const ON_INSPA_NAMES = [
  "breadcrumb.css",
  "design-tab.css",
  "flow-report.css",
  "handoff-sheet.css",
  "layers-find.css",
  "menus.css",
  "panel-heads.css",
  "placeholder.css",
  "plan-list.css",
  "tickets.css",
  "canvas-outline.css",
  "design-check.css",
  "option-tiles.css",
  "sessions.css",
  "sr-only.css",
  "canvas-chrome.css",
  "composer.css",
  "changes.css",
  "canvas-screens.css",
  "omnibar.css",
  "dock.css",
  "canvas-motion.css",
  "dock-open.css",
  "people.css",
  "share.css",
  "main-menu.css",
  "outline-tabs.css",
  "run-strip.css",
  "tour.css",
  "tour-demo.css",
  "splash.css",
  "scratch.css",
  "scratch-images.css",
  "quick-design.css",
  "option-frames.css",
  "home-bar.css",
  "activity.css",
  "canvas-menus.css",
  "canvas-panel.css",
  "change-cards.css",
  "change-groups.css",
  "check-badge.css",
  "chrome-heads.css",
  "composer-controls.css",
  "design-head.css",
  "design-scope-control.css",
  "design-scope.css",
  "dock-narrow.css",
  "focus.css",
  "frame-heads.css",
  "ink-fit.css",
  "ink-field.css",
] as const;

/** One block's custom properties, with the selectors around it (outermost first; `@media ...` included). */
interface Block {
  file: string;
  path: string[];
  props: Map<string, string>;
}

/** Every block in a stylesheet that sets a custom property. Comments are dropped. */
export function customPropertyBlocks(file: string, source: string): Block[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Block[] = [];
  const stack: { path: string[]; props: Map<string, string> }[] = [];
  let buf = "";
  const take = () => {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(buf);
    if (m && stack.length) stack[stack.length - 1]!.props.set(m[1]!, m[2]!.replace(/\s+/g, " "));
    buf = "";
  };
  for (const ch of css) {
    if (ch === "{") {
      const path = [...(stack[stack.length - 1]?.path ?? []), buf.trim().replace(/\s+/g, " ")];
      stack.push({ path, props: new Map() });
      buf = "";
    } else if (ch === "}") {
      take();
      const b = stack.pop();
      if (b && b.props.size) out.push({ file, ...b });
    } else if (ch === ";") take();
    else buf += ch;
  }
  return out;
}

const BLOCKS = cssFiles().flatMap((f) => customPropertyBlocks(f, readCss(f)));
/** A block on the root element: its var() aliases resolve against the same element's tokens. */
const onRoot = (b: Block) => b.path[b.path.length - 1]!.startsWith(":root");
/** tokens.css's light :root: the kit's inspa tokens and the Ink names (#220) are two `:root` blocks, read as one. */
const isBase = (b: Block) => b.file === "tokens.css" && b.path.join(" / ") === ":root";
const BASE: Block = { file: "tokens.css", path: [":root"], props: new Map(BLOCKS.filter(isBase).flatMap((b) => [...b.props])) };
const where = (b: Block) => `${b.file} ${b.path.join(" / ")}`;

/** Why `ink` and `inspa` can differ somewhere, or [] when they are the same value in every scope. */
function splits(ink: string, inspa: string): string[] {
  const out: string[] = [];
  const base = BASE.props.get(ink);
  if (base === undefined) return [`tokens.css :root does not set ${ink}`];
  if (!BASE.props.has(inspa)) return [`tokens.css :root does not set ${inspa}`];
  const alias = base === `var(${inspa})`;
  if (!alias && base !== BASE.props.get(inspa)) return [`tokens.css :root sets ${ink}: ${base} but ${inspa}: ${BASE.props.get(inspa)}`];
  const same = (b: Block) => b.props.get(ink) === `var(${inspa})` || (b.props.has(inspa) && b.props.get(ink) === b.props.get(inspa));
  for (const b of BLOCKS) {
    if (isBase(b)) continue;
    if (b.props.has(ink) && !same(b)) out.push(`${where(b)} sets ${ink}: ${b.props.get(ink)}`);
    // An alias on the root follows the root's own token; anywhere else (or for a literal pair) both must be set.
    if (b.props.has(inspa) && !b.props.has(ink) && (!alias || !onRoot(b))) out.push(`${where(b)} sets ${inspa} without ${ink}`);
  }
  return out;
}

describe("the Ink names move to the inspa names (#26)", () => {
  it.each(Object.entries(INSPA_NAME))("%s is exactly %s in every theme and scope", (ink, inspa) => {
    expect(splits(ink, inspa)).toEqual([]);
  });

  it("the check sees a theme that splits a pair", () => {
    const fake = customPropertyBlocks("fake.css", ".ip-present { --ink: #fff; }\n:root { --ip-raise: var(--ip-gray-6); }");
    expect(fake.map((b) => [b.path.join(" / "), [...b.props]])).toEqual([
      [".ip-present", [["--ink", "#fff"]]],
      [":root", [["--ip-raise", "var(--ip-gray-6)"]]],
    ]);
    expect(splits("--ip-inverse-bg", "--ink")).toContain("tokens.css .ip-present sets --ink without --ip-inverse-bg");
  });

  it("--ip-raise and --ip-accent-soft no longer split from --paper and --sel-soft (#130, DS-Dark)", () => {
    expect(splits("--ip-raise", "--paper")).toEqual([]);
    expect(splits("--ip-accent-soft", "--sel-soft")).toEqual([]);
  });

  it.each(ON_INSPA_NAMES)("%s uses the inspa names", (file) => {
    const used = [...readCss(file).matchAll(/var\((--ip-[\w-]+)/g)].map((m) => m[1]!).filter((n) => n in INSPA_NAME);
    expect(used, `${file}: use ${[...new Set(used)].map((n) => `${INSPA_NAME[n]} for ${n}`).join(", ")}`).toEqual([]);
  });
});

// One place the CSS guard tests find the stylesheets they check (#1310).
// The guards used to list file names by hand, so every new stylesheet meant editing each guard's list. Now they ask
// for every `packages/ui/src/*.css`: a new file is covered the day it is added, and no shared list is edited.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** packages/ui/src */
export const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The stylesheets ink.css was split into by area (#26), rules verbatim; styles.css imports them, in this order, where ink.css was. */
export const INK_AREAS = [
  "sr-only.css",
  "breadcrumb.css",
  "banner.css",
  "canvas-chrome.css",
  "panel-heads.css",
  "spark.css",
  "y2k.css",
  "menus.css",
  "composer.css",
  "placeholder.css",
  "pending.css",
  "design-check.css",
  "live-mark.css",
  "changes.css",
  "layers-find.css",
  "canvas-outline.css",
  "design-tab.css",
  "handoff-sheet.css",
  "option-tiles.css",
  "sessions.css",
  "canvas-screens.css",
  "omnibar.css",
  "flow-report.css",
  "plan-list.css",
  "tickets.css",
] as const;

/** The stylesheets ink-v8.css was split into (#26), each one contiguous run of it, rules verbatim; styles.css imports them, in this order, where ink-v8.css was. */
export const INK_V8_AREAS = [
  "dock.css",
  "chrome-heads.css",
  "main-menu.css",
  "tour.css",
  "activity.css",
  "scratch.css",
  "share.css",
  "design-scope.css",
  "people.css",
  "tour-demo.css",
  "splash.css",
  "scratch-images.css",
  "composer-controls.css",
  "design-head.css",
  "quick-design.css",
  "outline-tabs.css",
  "dock-narrow.css",
  "focus.css",
  "canvas-panel.css",
  "canvas-menus.css",
  "canvas-motion.css",
  "change-cards.css",
  "check-badge.css",
  "option-frames.css",
  "run-strip.css",
  "dock-open.css",
  "frame-heads.css",
  "design-scope-control.css",
  "home-bar.css",
  "change-groups.css",
] as const;

/** Every stylesheet in packages/ui/src (`src/*.css`), sorted by name. */
export function cssFiles(): string[] {
  return readdirSync(SRC)
    .filter((f) => f.endsWith(".css"))
    .sort();
}

/** tokens.css's first rule: the inspa tokens (design system and motion, light and dark) live in @inspa/kit (#220). */
export const KIT_TOKENS_IMPORT = '@import "@inspa/kit/tokens.css";';

/**
 * The text of one stylesheet in packages/ui/src. tokens.css comes with @inspa/kit/tokens.css in place of its import,
 * so a guard reads the inspa tokens and the Ink names as the one sheet the browser sees.
 */
export function readCss(file: string): string {
  const text = readFileSync(join(SRC, file), "utf8");
  if (!text.includes(KIT_TOKENS_IMPORT)) return text;
  const kit = readFileSync(createRequire(join(SRC, "..", "package.json")).resolve("@inspa/kit/tokens.css"), "utf8");
  return text.replace(KIT_TOKENS_IMPORT, () => kit);
}

/**
 * The custom properties tokens.css (with the kit's tokens, `readCss`) sets on `:root`: every top-level `:root` block
 * in light, every `:root` under `@media (prefers-color-scheme: dark)` (the dark overrides alone) or under
 * `@media (prefers-reduced-motion: reduce)`. Later blocks win, as in the cascade.
 */
export function rootTokens(scope: "light" | "dark" | "reduce"): Map<string, string> {
  const media = { light: "", dark: "@media (prefers-color-scheme: dark)", reduce: "@media (prefers-reduced-motion: reduce)" }[scope];
  const out = new Map<string, string>();
  const take = (body: string) => {
    for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  };
  for (const [prelude, body] of topBlocks(readCss("tokens.css").replace(/\/\*[\s\S]*?\*\//g, ""))) {
    if (!media && prelude === ":root") take(body);
    if (media && prelude === media) for (const [inner, innerBody] of topBlocks(body)) if (inner === ":root") take(innerBody);
  }
  return out;
}

/** The top-level blocks of `css` (no comments), in order, as `[prelude, body]`. */
function topBlocks(css: string): [string, string][] {
  const out: [string, string][] = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === ";") start = i + 1;
    if (css[i] !== "{") continue;
    let depth = 1;
    let j = i + 1;
    for (; j < css.length && depth; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
    }
    out.push([css.slice(start, i).trim(), css.slice(i + 1, j - 1)]);
    start = j;
    i = j - 1;
  }
  return out;
}

/**
 * The stylesheets a guard checks: every `src/*.css` except the ones named in `notGuarded`, each with the reason it
 * is outside that guard. `notGuarded` only ever shrinks: a new stylesheet is guarded without being listed anywhere.
 * Throws when a file named there is gone, so the list cannot go stale.
 */
export function guardedCss(notGuarded: Record<string, string> = {}): string[] {
  const all = cssFiles();
  const gone = Object.keys(notGuarded).filter((f) => !all.includes(f));
  if (gone.length) throw new Error(`notGuarded names stylesheets that no longer exist: ${gone.join(", ")}`);
  return all.filter((f) => !(f in notGuarded));
}

/** The files `styles.css` @imports, in order (the cascade order of the editor's sheet). */
export function styleImports(): string[] {
  return [
    ...readCss("styles.css")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/@import\s+"\.\/([^"]+)";/g),
  ].map((m) => m[1]!);
}

/**
 * The editor's whole sheet as the browser sees it: every file `styles.css` imports, in import order, then any
 * rule `styles.css` holds itself. A guard that asks "what does this selector end up with" reads this.
 */
export function cascadeCss(): string {
  const own = readCss("styles.css").replace(/@import[^;]*;/g, "");
  return [...styleImports().map(readCss), own].join("\n");
}

/**
 * An exception to a guard, written next to the rule it excuses instead of in a list in the guard's test:
 *
 *   .ip-frame { background: #fff; /* allow-literal: #fff -- the frame stands in for the user's app *\/ }
 *
 * The comment sits anywhere inside the rule's braces and applies to that rule only (`selector` is the innermost
 * block's selector, as the guards' parsers write it). A comment outside every rule applies to the file (`selector` is "").
 * `text` is everything after `allow-<kind>:`; by convention `<what> -- <reason>`, see `allowParts`.
 */
export interface Allow {
  file: string;
  line: number;
  selector: string;
  kind: string;
  text: string;
}

/** Every `allow-<kind>: ...` comment in one stylesheet, with the rule it sits in. */
export function allows(file: string, css: string): Allow[] {
  const out: Allow[] = [];
  const stack: string[] = [];
  let buf = "";
  for (let i = 0; i < css.length; i++) {
    if (css.startsWith("/*", i)) {
      const end = css.indexOf("*/", i + 2);
      const body = css.slice(i + 2, end < 0 ? css.length : end);
      const m = /^\s*allow-([a-z][a-z-]*):\s*([\s\S]*?)\s*$/.exec(body);
      if (m)
        out.push({ file, line: css.slice(0, i).split("\n").length, selector: stack[stack.length - 1] ?? "", kind: m[1]!, text: m[2]!.replace(/\s+/g, " ") });
      buf += " ";
      i = end < 0 ? css.length : end + 1;
      continue;
    }
    const ch = css[i];
    if (ch === "{") stack.push(buf.trim().replace(/\s+/g, " "));
    else if (ch === "}") stack.pop();
    if (ch === "{" || ch === "}" || ch === ";") buf = "";
    else buf += ch;
  }
  return out;
}

/** `<what> -- <reason>` split in two; the reason is "" when there is no ` -- `. */
export function allowParts(text: string): { what: string; reason: string } {
  const at = text.indexOf(" -- ");
  return at < 0 ? { what: text.trim(), reason: "" } : { what: text.slice(0, at).trim(), reason: text.slice(at + 4).trim() };
}

/** The `allow-<kind>` comments of `kind` in the given stylesheets. */
export function allowsIn(files: string[], kind: string): Allow[] {
  return files.flatMap((f) => allows(f, readCss(f))).filter((a) => a.kind === kind);
}

/**
 * Every kind a guard reads. A comment with another kind is a typo that would excuse nothing, so test/css.test.ts
 * fails on it. Adding a guard with its own exceptions adds its kind here.
 */
export const ALLOW_KINDS: Record<string, string> = {
  literal: "styles.tokens.test.ts: a colour, font-size, radius or z-index literal. `allow-literal: <literal>[, <literal>] -- <reason>`",
  focus: "styles.tokens.test.ts: a focus style without a ring token, or an outline removed with no ring. `allow-focus: <reason>`",
  height: "styles.tokens.test.ts: a kit.css height off the control scale. `allow-height: <prop>: <value> -- <reason>`",
  mono: "mono.test.ts: a rule that sets the mono face. `allow-mono: code|path|token|value|kbd|diff[ -- <note>]`",
  "off-grid": "grid4.test.ts: how many off-grid px literals the rule had when the guard landed (#910 works them down). `allow-off-grid: <count>`",
  accent: "ink.test.ts: how many times the file may use var(--ip-accent); file level, only ever lowered. `allow-accent: <count>[ -- <note>]`",
};

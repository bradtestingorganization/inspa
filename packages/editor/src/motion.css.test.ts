// T-MO-03 (master doc › Canvas screens › V3-01 Motion, M3 "Compositor only"): parses every .css file under
// packages/editor/src and packages/kit. No transition or @keyframes touches width, height, top, left, right, bottom,
// margin, padding, filter or box-shadow; no transition tweens a colour (V3-12 MO-TH-1: colour transitions are banned); every timing function (the -timing-function longhands and the ones inside the
// transition and animation shorthands) is a var(--spring-*), a var(--ease-*) or linear.
import { describe, expect, it } from "vitest";

// The editor compiles against the DOM only (tsconfig types: []), so node:fs is loaded by name and typed by hand here.
interface Fs {
  readdirSync(dir: string): string[];
  readFileSync(file: string, encoding: "utf8"): string;
  statSync(p: string): { isDirectory(): boolean };
}
const fsModule = "node:fs";
const { readdirSync, readFileSync, statSync } = (await import(/* @vite-ignore */ fsModule)) as Fs;
const join = (...parts: string[]) => parts.join("/").replace(/\/+/g, "/");
const root = decodeURIComponent(new URL("../../..", import.meta.url).pathname).replace(/\/$/, "");
const relative = (from: string, to: string) => to.slice(from.length + 1);
const DIRS = [join(root, "packages/editor/src"), join(root, "packages/kit")];

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...cssFiles(p));
    else if (name.endsWith(".css")) out.push(p);
  }
  return out;
}

/** Properties that make the browser lay out or repaint every frame (M3). Longhands count: margin-top, padding-left. */
const BANNED =
  /^(?:width|height|min-width|max-width|min-height|max-height|top|left|right|bottom|inset(?:-[\w-]+)?|margin(?:-[\w-]+)?|padding(?:-[\w-]+)?|filter|box-shadow)$/;
/**
 * V3-12 MO-TH-1: a theme switch is one crossfade of the whole window, so no element transitions its own colour (nor
 * `all`, which includes it). A fill that must fade does it with a layer's opacity.
 */
const COLOUR =
  /^(?:all|color|background|background-color|border-color|border-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?-color|outline-color|text-decoration-color|caret-color|fill|stroke)$/;
/** Literal timing functions: the keywords and the function forms. var(--spring-*), var(--ease-*) and linear pass. */
const LITERAL_TIMING = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|step-start|step-end)(?![\w-])|(?<![\w-])(?:cubic-bezier|steps|linear)\(/g;
const ALLOWED_TIMING = /^(?:var\(--spring-[\w-]+\)|var\(--ease-[\w-]+\)|linear)$/;

/** Splits on top-level commas (not inside parentheses). */
function splitTop(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

interface Problem {
  file: string;
  line: number;
  what: string;
}

function scan(file: string): Problem[] {
  const raw = readFileSync(file, "utf8");
  // Blank comments out but keep their newlines, so line numbers stay true.
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, (c: string) => c.replace(/[^\n]/g, " "));
  const rel = relative(root, file);
  const lineOf = (i: number) => css.slice(0, i).split("\n").length;
  const problems: Problem[] = [];

  for (const m of css.matchAll(/(?<![\w-])(transition(?:-property|-timing-function)?|animation(?:-timing-function)?)\s*:\s*([^;}]+)/g)) {
    const [, prop, value] = m as unknown as [string, string, string];
    const at = lineOf(m.index ?? 0);
    if (prop === "transition" || prop === "transition-property") {
      for (const part of splitTop(value)) {
        const first = part.split(/\s+/)[0] ?? "";
        if (BANNED.test(first)) problems.push({ file: rel, line: at, what: `${prop} moves ${first}` });
        if (COLOUR.test(first)) problems.push({ file: rel, line: at, what: `${prop} tweens colour (${first})` });
      }
    }
    if (prop.endsWith("-timing-function")) {
      for (const part of splitTop(value)) {
        if (!ALLOWED_TIMING.test(part)) problems.push({ file: rel, line: at, what: `${prop}: ${part}` });
      }
    } else if (prop === "transition" || prop === "animation") {
      for (const t of value.matchAll(LITERAL_TIMING)) {
        if (t[0] === "linear(") problems.push({ file: rel, line: at, what: `${prop} uses a literal linear()` });
        else problems.push({ file: rel, line: at, what: `${prop} uses ${t[0].replace("(", "()")}` });
      }
    }
  }

  // @keyframes name { 0% { ... } to { ... } }: every declared property inside.
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      if (css[i] === "}") depth--;
      i++;
    }
    const body = css.slice(start, i - 1);
    for (const d of body.matchAll(/([\w-]+)\s*:/g)) {
      const name = d[1]!;
      if (BANNED.test(name)) {
        problems.push({ file: rel, line: lineOf(start + (d.index ?? 0)), what: `@keyframes ${m[1]} animates ${name}` });
      }
      if (name === "animation-timing-function") {
        const v = /animation-timing-function\s*:\s*([^;}]+)/.exec(body.slice(d.index ?? 0));
        for (const part of splitTop(v?.[1] ?? "")) {
          if (!ALLOWED_TIMING.test(part)) problems.push({ file: rel, line: lineOf(start + (d.index ?? 0)), what: `@keyframes ${m[1]} timing ${part}` });
        }
      }
    }
  }
  return problems;
}

describe("T-MO-03: editor and kit CSS move on the compositor, on the V3 curves (V3-01 M3)", () => {
  const files = DIRS.flatMap(cssFiles);

  it("finds the stylesheets", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("no transition or @keyframes touches layout or paint properties, and every timing function is a token or linear", () => {
    const problems = files.flatMap(scan).map((p) => `${p.file}:${p.line} ${p.what}`);
    expect(problems).toEqual([]);
  });
});

// V3-01 & V3-09 › Done when: the old one-off keyframes are deleted or rewritten as a recipe. These (#1089 P0 part
// 2b-iv-B, P7b V3-09) now use the kit's shared k-fade, v3-wind, or liquid in script; neither a declaration nor a user is left.
describe("V3-01 / V3-09 Done when: one-off ed-* keyframes are gone (#1089 2b-iv-B, P7b)", () => {
  const GONE = [
    "ed-f-in",
    "ed-f-spring",
    "ed-fd-in",
    "ed-sbar-in",
    "ed-strip-in",
    "ed-tools-in",
    "ed-tools-back",
    "ed-rise",
    "ed-fade",
    "ed-fade-in",
    "ed-ring-turn",
    "ed-ring-out",
    "ed-tray-rise",
  ];
  const files = cssFiles(join(root, "packages/editor/src"));

  it("no editor stylesheet declares or uses them", () => {
    const found: string[] = [];
    for (const file of files) {
      const css = readFileSync(file, "utf8");
      for (const name of GONE) {
        if (new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(css)) found.push(`${relative(root, file)} ${name}`);
      }
    }
    expect(found).toEqual([]);
  });
});

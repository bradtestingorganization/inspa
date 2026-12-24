/** The fonts a project has, and how a font stack reads to a person. */
import { shortName, type Token } from "./fieldModel.js";

/** A stack to compare: `'Open Sans',serif` and `"Open Sans", serif` are one. */
export const normStack = (stack: string) =>
  stack
    .replace(/["']/g, "")
    .replace(/\s*,\s*/g, ",")
    .trim()
    .toLowerCase();

const SYSTEM = /^(system-ui|ui-[a-z-]+|-apple-system|blinkmacsystemfont|sans-serif|serif|monospace|cursive)$/i;

/** The first family of a stack, as its maker writes it: `__Playfair_Display_5cfdac, serif` (next/font) is Playfair Display. */
export function familyOf(stack: string): string {
  const first = (stack.split(",")[0] ?? "").trim().replace(/^["']|["']$/g, "");
  if (!first || /^var\(/i.test(first)) return "";
  if (SYSTEM.test(first)) {
    // A stack of the system's own fonts ends in what kind they are: `ui-monospace, Menlo, monospace`.
    const last = (stack.split(",").pop() ?? "").trim().toLowerCase();
    return last === "serif" || last === "ui-serif" ? "System serif" : /mono/.test(last) ? "System mono" : "System font";
  }
  const next = /^__(.+)_[0-9a-f]{6}$/.exec(first);
  return next ? next[1]!.replace(/_/g, " ") : first;
}

/** The project's fonts among its tokens: `--font-sans`, not `--font-size-sm` or `--font-weight-bold`. */
export const fontTokens = (tokens: readonly Token[]): Token[] =>
  tokens.filter(
    (t) =>
      /(^|-)font(-|$)/i.test(t.name) &&
      !/^(#|rgb|hsl|oklch)/i.test(t.value.trim()) &&
      !/size|weight|leading|line|tracking|spacing|style|feature|variation/i.test(t.name) &&
      !/^[\d.]/.test(t.value.trim()),
  );

/** What a font of the project is called: its family, or its own name where the page fills the family in (`var(--font-geist)`). */
export const fontName = (t: Token): string => familyOf(t.value) || shortName(t.name).replace(/^font-/, "");

/** The font file types a browser takes, by the file's ending (it often has no type of its own). */
const FILES: Record<string, string> = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };

/** What a font file is added as: `BrandSans-Regular.woff2` is Brand Sans; null when it is no font file. */
export function fontFile(name: string): { family: string; mediaType: string } | null {
  const m = /^(.*)\.([a-z0-9]+)$/i.exec(name);
  const mediaType = m && FILES[m[2]!.toLowerCase()];
  if (!mediaType) return null;
  const family = m[1]!
    .replace(/[-_ ](regular|variable\w*|normal|book|roman|wght)$/i, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .slice(0, 60);
  return { family: family || "My font", mediaType };
}

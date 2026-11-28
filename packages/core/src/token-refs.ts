/**
 * Tokens tab "Where used" (#356): the source files that reference a design token.
 *
 * A plain text scan of the project's source and style files (same walk and skipped
 * directories as token discovery), so it works for any framework: `--color-accent`
 * matches `var(--color-accent)` and its declaration, but not `--color-accent-hover`.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { walkProjectFiles } from "./context.js";
import { LEGACY_CONFIG_FILE } from "./legacy-names.js";

export interface TokenRef {
  /** Relative to the project root, POSIX. */
  file: string;
  line: number;
  /** The line, trimmed (at most 160 characters). */
  text: string;
  /** True when the line declares the token (`--name:` / `"name":`) rather than using it. */
  definition?: boolean;
}

const SOURCE_EXT = new Set([
  ".css", ".scss", ".sass", ".less", ".pcss", ".styl",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
  ".vue", ".svelte", ".astro", ".html", ".mdx", ".json",
]);
const SKIP_FILES = new Set(["package.json", "package-lock.json", "tsconfig.json", "inspa.config.json", LEGACY_CONFIG_FILE]);
const MAX_FILE_BYTES = 512 * 1024;

/** Defaults for one scan. */
export const MAX_TOKEN_REFS = 200;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A regex matching `name` as a whole token name (not a prefix of a longer one). */
export function tokenNamePattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(name)}(?![A-Za-z0-9_-])`);
}

/** References to `name` in one file's text. */
export function refsInText(text: string, name: string, file: string): TokenRef[] {
  if (!name || !text.includes(name)) return [];
  const re = tokenNamePattern(name);
  const def = new RegExp(`(?<![A-Za-z0-9_-])["']?${escapeRe(name)}["']?\\s*:`);
  const out: TokenRef[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!re.test(raw)) return;
    const t = raw.trim();
    out.push({ file, line: i + 1, text: t.length > 160 ? `${t.slice(0, 157)}...` : t, ...(def.test(raw) ? { definition: true } : {}) });
  });
  return out;
}

/** The project's source and style files Where used scans: `{ rel, text }` (rel is POSIX, root-relative). */
export function* tokenSourceFiles(root: string): Generator<{ abs: string; rel: string; text: string }> {
  for (const abs of walkProjectFiles(root)) {
    const base = path.basename(abs);
    if (SKIP_FILES.has(base) || !SOURCE_EXT.has(path.extname(base).toLowerCase())) continue;
    let text: string;
    try {
      if (statSync(abs).size > MAX_FILE_BYTES) continue;
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    yield { abs, rel: path.relative(root, abs).split(path.sep).join("/"), text };
  }
}

/** Every reference to the token `name` under `root` (uses first, then declarations; at most `max`). */
export function findTokenRefs(root: string, name: string, max = MAX_TOKEN_REFS): { refs: TokenRef[]; truncated: boolean } {
  const all: TokenRef[] = [];
  if (!/^[A-Za-z0-9_.$-]{1,128}$/.test(name)) return { refs: [], truncated: false };
  for (const f of tokenSourceFiles(root)) all.push(...refsInText(f.text, name, f.rel));
  const sorted = [...all.filter((r) => !r.definition), ...all.filter((r) => r.definition)];
  return { refs: sorted.slice(0, max), truncated: sorted.length > max };
}

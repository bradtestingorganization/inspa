/**
 * Generated token files (TK-4, #1693): a team that keeps its tokens in JSON and builds CSS from them
 * (Style Dictionary, Terrazzo, a script) runs the app on the built CSS, but the source of truth is the
 * JSON. An edit written only to the built CSS is undone by the next token build, so a token edit has to
 * land in the source.
 *
 * A tokens file is **generated** when:
 * - `inspa.config.json` lists it in `"tokens": { "generated": [...] }`, or
 * - a header comment in its first 5 lines says so (`Do not edit`, `auto-generated`, `generated from|by`), or
 * - it sits under a build output folder (`dist/`, `build/`, `out/`, a Vite `build.outDir`).
 * `"tokens": { "source": [...] }` lists a file that is never generated (and is a source).
 *
 * Its **source** for a token is the first tokens JSON file that defines the same token (`--a-b-c` is
 * `a.b.c`, per mode): a JSON file the header names first, then the configured sources, then every
 * discovered tokens JSON file.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { InspaConfig } from "./context.js";

/** A header that marks a generated file. Checked against the first {@link HEADER_LINES} lines only. */
export const GENERATED_HEADER = /do not edit|auto-?generated|generated (from|by)/i;
export const HEADER_LINES = 5;

/**
 * A header that says *another* file is built from this one (Ledgerly's "`src/tokens.json` is generated from this
 * file"): this file is the source, not the output.
 */
const SOURCE_OF_GENERATED = /\bgenerated (from|by) (this|these) (file|files|stylesheet)\b/gi;

/** The header of `text` (its first 5 lines) says it is generated. */
export function hasGeneratedHeader(text: string): boolean {
  const head = text.split(/\r?\n/, HEADER_LINES).join("\n").replace(SOURCE_OF_GENERATED, "");
  return GENERATED_HEADER.test(head);
}

/** Build output folders every bundler uses by default. */
const OUT_DIRS = ["dist", "build", "out", ".next", ".output", "storybook-static"];

/** The project's build output folders, root-relative: the defaults plus a Vite config's `build.outDir`. */
export function buildOutDirs(root: string): string[] {
  const out = new Set(OUT_DIRS);
  let names: string[] = [];
  try {
    names = readdirSync(root).filter((n) => /^vite\.config\.[cm]?[jt]s$/.test(n));
  } catch {
    /* no root: defaults only */
  }
  for (const n of names) {
    try {
      const m = /\boutDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(readFileSync(path.join(root, n), "utf8"));
      if (m) out.add(m[1]!.replace(/^\.\//, "").replace(/\/+$/, ""));
    } catch {
      /* unreadable config: skip */
    }
  }
  return [...out].filter(Boolean);
}

const posix = (p: string) => p.split(path.sep).join("/").replace(/^\.\//, "");

/** `rel` (root-relative) is inside one of `dirs`. */
const under = (rel: string, dirs: readonly string[]) => dirs.some((d) => rel === d || rel.startsWith(`${d}/`));

/** `"tokens": { "source", "generated" }` from inspa.config.json, root-relative and POSIX. */
export function tokenRoles(config: InspaConfig): { source: string[]; generated: string[] } {
  return { source: (config.tokenSource ?? []).map(posix), generated: (config.tokenGenerated ?? []).map(posix) };
}

/** Why `rel` counts as generated, or null when it doesn't. `text` is the file's contents (read when absent). */
export function generatedReason(root: string, rel: string, config: InspaConfig, text?: string): string | null {
  const file = posix(rel);
  const roles = tokenRoles(config);
  if (roles.source.includes(file)) return null;
  if (roles.generated.includes(file)) return `inspa.config.json lists it in "tokens.generated"`;
  if (!file.endsWith(".css")) return null;
  if (under(file, buildOutDirs(root))) return "it is in a build output folder";
  let body = text;
  if (body === undefined) {
    try {
      body = readFileSync(path.join(root, file), "utf8");
    } catch {
      return null;
    }
  }
  return hasGeneratedHeader(body) ? "its header says it is generated" : null;
}

/** The JSON files a generated file's header names (`Generated from tokens/tokens.json`), that exist. */
export function headerSources(root: string, rel: string, text: string): string[] {
  const head = text.split(/\r?\n/, HEADER_LINES).join("\n");
  const out: string[] = [];
  for (const m of head.matchAll(/([A-Za-z0-9_./-]+\.json)\b/g)) {
    const named = m[1]!.replace(/^\.\//, "");
    // Relative to the root, else to the generated file's folder.
    for (const cand of [named, posix(path.join(path.dirname(rel), named))]) {
      if (!cand.startsWith("..") && existsSync(path.join(root, cand)) && !out.includes(cand)) {
        out.push(cand);
        break;
      }
    }
  }
  return out;
}

/** The notice an edit that went to the source shows once. */
export function generatedNotice(source: string, generated: readonly string[]): string {
  const g = generated.length === 1 ? `${generated[0]} is generated` : `${generated.join(" and ")} are generated`;
  return `Saved to ${source}. ${g}; run your token build to regenerate ${generated.length === 1 ? "it" : "them"}.`;
}

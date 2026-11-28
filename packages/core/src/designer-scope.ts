/**
 * Designer scope (#737): an engineering lead limits which files designer edits may touch.
 *
 *   // inspa.config.json
 *   { "designerScope": { "allow": ["src/components/**", "src/styles/**"], "deny": ["src/components/legacy/**"] } }
 *
 * A path is in scope when it matches an `allow` pattern (or `allow` is empty/absent) and no
 * `deny` pattern. Paths are relative to the project root, with forward slashes. Inspa's own
 * working files under `.inspa/` (sessions, caches) and the drafts in `inspa/drafts/` (prototype
 * screens and component proposals, #28) are always in scope: they are not the app's code.
 *
 * Patterns are globs: `*` is any run of characters inside one folder, `**` any number of
 * folders (including none), `?` one character, `{a,b}` either alternative. A pattern without
 * glob characters matches that file and everything under it (`src/styles` = `src/styles/**`).
 *
 * Deterministic edits call {@link assertInDesignerScope} before they write, so an edit outside
 * the scope is refused with {@link OutOfScopeError} and nothing changes. Agent edits get
 * {@link scopeInstructions} with their prompt, and any file they change outside the scope is put
 * back by {@link revertOutOfScope} and reported in the step.
 */
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { loadConfig, type DesignerScope } from "./context.js";
import { DRAFTS_PATH } from "./design-workspace.js";
import type { DiffBaseline } from "./edit/diff.js";
import type { TreeSnapshot } from "./edit/git.js";

const exec = promisify(execFile);

/** Thrown by a deterministic edit that would change a file outside the designer scope. */
export class OutOfScopeError extends Error {
  readonly reason = "out-of-scope" as const;
  constructor(
    /** The files (root-relative, POSIX) outside the scope. */
    readonly files: string[],
    readonly scope: DesignerScope,
  ) {
    super(
      `${files.length === 1 ? `${files[0]} is` : `${files.join(", ")} are`} outside the designer scope set in inspa.config.json ` +
        `(${describeDesignerScope(scope)}). Ask an engineer to make this change, or to widen "designerScope".`,
    );
    this.name = "OutOfScopeError";
  }
}

const cache = new Map<string, RegExp>();

/** Compile one glob pattern (see the module doc) to an anchored RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const hit = cache.get(pattern);
  if (hit) return hit;
  let p = normalizeRel(pattern);
  if (!/[*?{]/.test(p)) {
    // A plain path: that file, or everything under that folder.
    const plain = new RegExp(`^${escapeRe(p.replace(/\/$/, ""))}(?:/.*)?$`);
    cache.set(pattern, plain);
    return plain;
  }
  if (p.endsWith("/")) p += "**";
  let re = "";
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "*") {
      if (p[i + 1] === "*") {
        const atStart = i === 0 || p[i - 1] === "/";
        const atEnd = i + 2 === p.length || p[i + 2] === "/";
        if (atStart && atEnd) {
          // `**/` = zero or more folders; a trailing `**` = anything below.
          if (i + 2 === p.length) re += ".*";
          else {
            re += "(?:.*/)?";
            i++; // skip the slash after `**`
          }
          i++;
          continue;
        }
        i++;
        re += "[^/]*";
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      depth++;
      re += "(?:";
    } else if (c === "}" && depth > 0) {
      depth--;
      re += ")";
    } else if (c === "," && depth > 0) re += "|";
    else re += escapeRe(c);
  }
  const out = new RegExp(`^${re}$`);
  cache.set(pattern, out);
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when root-relative `file` matches glob `pattern`. */
export function matchesGlob(file: string, pattern: string): boolean {
  return globToRegExp(pattern).test(normalizeRel(file));
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "");
}

/** True when root-relative `file` may be changed by a designer edit under `scope` (undefined = no limit). */
export function inDesignerScope(scope: DesignerScope | undefined, file: string): boolean {
  if (!scope) return true;
  const rel = normalizeRel(file);
  if (rel === ".inspa" || rel.startsWith(".inspa/") || rel.startsWith(`${DRAFTS_PATH}/`)) return true;
  if (scope.deny?.some((p) => matchesGlob(rel, p))) return false;
  if (!scope.allow?.length) return true;
  return scope.allow.some((p) => matchesGlob(rel, p));
}

/** The files of `files` that are outside `scope`. */
export function outOfScope(scope: DesignerScope | undefined, files: readonly string[]): string[] {
  return scope ? files.filter((f) => !inDesignerScope(scope, f)) : [];
}

/** The project's designer scope from `inspa.config.json`, or undefined when there is none. */
export function designerScope(root: string): DesignerScope | undefined {
  return loadConfig(root).designerScope;
}

/** One line: `allow src/components/**, src/styles/**; deny src/legacy/**`. */
export function describeDesignerScope(scope: DesignerScope): string {
  const parts: string[] = [];
  parts.push(`allow ${scope.allow?.length ? scope.allow.join(", ") : "everything"}`);
  if (scope.deny?.length) parts.push(`deny ${scope.deny.join(", ")}`);
  return parts.join("; ");
}

/**
 * Refuse a deterministic edit that would write `files` (absolute, or relative to `root`)
 * outside the project's designer scope. Call it before writing anything.
 */
export function assertInDesignerScope(root: string, files: readonly string[]): void {
  const scope = designerScope(root);
  if (!scope) return;
  const rootAbs = path.resolve(root);
  const rels = files.map((f) => path.relative(rootAbs, path.resolve(rootAbs, f)).split(path.sep).join("/"));
  const outside = [...new Set(outOfScope(scope, rels))];
  if (outside.length) throw new OutOfScopeError(outside, scope);
}

/** The agent's instructions for `scope` (#737), appended to its prompt. */
export function scopeInstructions(scope: DesignerScope): string {
  const lines = ["Designer scope (set by the project's engineers in inspa.config.json): only change files that match"];
  lines.push(scope.allow?.length ? scope.allow.map((p) => `  - ${p}`).join("\n") : "  - any path");
  if (scope.deny?.length) lines.push("and never change files that match", scope.deny.map((p) => `  - ${p}`).join("\n"));
  lines.push(
    "Changes to any other file are reverted automatically after you finish. If the request cannot be done inside this scope, " +
      "do what you can inside it and say what is left for an engineer.",
  );
  return lines.join("\n");
}

/** What {@link revertOutOfScope} did. */
export interface ScopeRevert {
  /** Files put back the way they were before the edit. */
  reverted: string[];
  /** Out-of-scope files that could not be put back (too big to have been kept, or a write failed). */
  kept: string[];
}

/**
 * Put back the out-of-scope `files` an agent changed (#737). `before` and `baseline` are the
 * tree snapshot and dirty-file contents taken before the edit (see `runEdit`): a file that was
 * dirty is restored from `baseline`; a clean one from git `HEAD`; a file that did not exist is removed.
 */
export async function revertOutOfScope(
  root: string,
  files: readonly string[],
  before: TreeSnapshot,
  baseline: DiffBaseline | undefined,
): Promise<ScopeRevert> {
  const out: ScopeRevert = { reverted: [], kept: [] };
  for (const rel of files) {
    const abs = path.join(root, rel);
    try {
      if (before.has(rel)) {
        const was = baseline?.get(rel);
        if (was === undefined || was === "too-big") {
          out.kept.push(rel);
          continue;
        }
        if (was === null) {
          await rm(abs, { force: true }); // it was deleted before the edit
        } else {
          await mkdir(path.dirname(abs), { recursive: true });
          await writeFile(abs, was);
        }
      } else if (await inHead(root, rel)) {
        await exec("git", ["checkout", "HEAD", "--", rel], { cwd: root });
      } else {
        await rm(abs, { force: true });
      }
      out.reverted.push(rel);
    } catch {
      out.kept.push(rel);
    }
  }
  return out;
}

async function inHead(root: string, rel: string): Promise<boolean> {
  try {
    await exec("git", ["cat-file", "-e", `HEAD:./${rel}`], { cwd: root });
    return true;
  } catch {
    return false;
  }
}

/** The PR-body section for a handoff under a designer scope (#737); `[]` when there is no scope. */
export function designerScopeSection(scope: DesignerScope | undefined, files: readonly string[]): string[] {
  if (!scope) return [];
  const lines = ["## Designer scope", ""];
  lines.push(`Allowed: ${scope.allow?.length ? scope.allow.map((p) => `\`${p}\``).join(", ") : "_everything_"}`);
  if (scope.deny?.length) lines.push(`Denied: ${scope.deny.map((p) => `\`${p}\``).join(", ")}`);
  lines.push("");
  const outside = [...new Set(outOfScope(scope, files))];
  if (outside.length) {
    lines.push(`**Outside the scope:** ${outside.map((f) => `\`${f}\``).join(", ")}. Review these by hand: they were not made by a scoped Inspa edit.`);
  } else {
    const n = new Set(files).size;
    lines.push(`Confirmed: all ${n} changed file${n === 1 ? " is" : "s are"} inside the scope; no out-of-scope files changed.`);
  }
  return lines;
}

/**
 * Rename a token across the repo (#454): the Tokens tab's **Rename…** rewrites a design token's
 * definition and every reference to it as one session step.
 *
 * What changes, in every source and style file Where used scans (`tokenSourceFiles`):
 * - `--old` as a whole token name → `--new`, anywhere: `var(--old)`, declarations (light and dark),
 *   `"--old"` in TS/JSON maps, comments. `--space-1` never touches `--space-10` or `--space-1-x`.
 * - In JSON and JS/TS files only, a quoted bare name `"old"` / `'old'` → `"new"`: flat tokens.json
 *   keys and `tokens["old"]` lookups (tokens discovered from JSON drop the `--`).
 *
 * The plan is computed first (every file and line that will change). It's refused, not partial,
 * when it would change more than `MAX_TOKEN_REFS` lines, when the new name is invalid or already
 * in use, or when the result wouldn't define the new name and drop the old one in the tokens files
 * (e.g. a nested JSON token moved to another group: `--color-accent` → `--brand-accent`).
 * - In tokens JSON (#1505), a nested token's own key when the new name keeps its group
 *   (`{"color": {"accent": …}}` → `{"color": {"primary": …}}`) and every `{color.accent}` alias.
 *
 * Callers record the write as one `tokens` session step (one Undo reverts every file).
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { discoverTokens, loadConfig, parseCssTokens, parseJsonTokens } from "../context.js";
import { MAX_TOKEN_REFS, tokenSourceFiles } from "../token-refs.js";
import { tokenNameProblem } from "../tokens-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { JsonTokenError, renameJsonTokenInText } from "./token-json.js";

export type TokenRenameReason = "invalid" | "not-found" | "taken" | "same" | "too-many" | "unsupported";

export class TokenRenameError extends Error {
  constructor(
    message: string,
    readonly reason: TokenRenameReason,
  ) {
    super(message);
    this.name = "TokenRenameError";
  }
}

export interface TokenRename {
  /** The token's current name, e.g. `--blue-2`. */
  from: string;
  /** Its new name, e.g. `--color-accent`. */
  to: string;
}

/** One line the rename changes. */
export interface TokenRenameChange {
  /** Root-relative, POSIX. */
  file: string;
  line: number;
  /** The line before and after, trimmed (at most 160 characters each). */
  before: string;
  after: string;
}

export interface TokenRenamePlan extends TokenRename {
  /** Every changed line (at most `MAX_TOKEN_REFS`), in file order. */
  changes: TokenRenameChange[];
  /** The files that change, in order. */
  files: string[];
  /** True when more lines would change than `changes` holds: the rename is refused. */
  truncated: boolean;
}

export interface TokenRenameResult extends TokenRenamePlan {
  /** Changed lines in total. */
  count: number;
}

const QUOTED_EXT = new Set([".json", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);
const NAME_CHARS = "A-Za-z0-9_-";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Validate a `TokenRename` from JSON. Throws TokenRenameError("invalid" | "same"). */
export function parseTokenRename(raw: unknown): TokenRename {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const from = typeof r.from === "string" ? r.from.trim() : "";
  const to = typeof r.to === "string" ? r.to.trim() : "";
  if (!from.startsWith("--") || !new RegExp(`^--[${NAME_CHARS}]{1,128}$`).test(from)) {
    throw new TokenRenameError("Say which token to rename (e.g. --blue-2)", "invalid");
  }
  const problem = tokenNameProblem(to);
  if (problem) throw new TokenRenameError(problem, "invalid");
  if (to === from) throw new TokenRenameError(`${to} is already its name`, "same");
  return { from, to };
}

const clip = (t: string) => (t.length > 160 ? `${t.slice(0, 157)}...` : t);

/**
 * `text` with the token renamed (see the module comment). `file` decides whether quoted bare
 * names (`"old"`) are renamed too: only in JSON and JS/TS files.
 */
export function renameTokenInText(text: string, rename: TokenRename, file: string): string {
  const { from, to } = rename;
  const bareFrom = from.slice(2);
  if (!text.includes(bareFrom)) return text;
  let out = text.replace(new RegExp(`(?<![${NAME_CHARS}])${escapeRe(from)}(?![${NAME_CHARS}])`, "g"), to);
  if (QUOTED_EXT.has(path.extname(file).toLowerCase())) {
    out = out.replace(new RegExp(`(["'])${escapeRe(bareFrom)}\\1`, "g"), (_m, q: string) => `${q}${to.slice(2)}${q}`);
  }
  return out;
}

/** The lines that differ between `before` and `after` (a rename keeps the line count). */
function changedLines(before: string, after: string, file: string): TokenRenameChange[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const out: TokenRenameChange[] = [];
  a.forEach((l, i) => {
    if (l !== b[i]) out.push({ file, line: i + 1, before: clip(l.trim()), after: clip((b[i] ?? "").trim()) });
  });
  return out;
}

interface Planned extends TokenRenameResult {
  writes: Array<{ abs: string; text: string; original: string }>;
}

function plan(root: string, rename: TokenRename, max: number): Planned {
  let found: ReturnType<typeof discoverTokens>;
  try {
    found = discoverTokens(root, loadConfig(root));
  } catch (err) {
    throw new TokenRenameError((err as Error).message, "not-found");
  }
  const { from, to } = rename;
  if (!found.tokens.some((t) => t.name === from)) throw new TokenRenameError(`The design system has no ${from}`, "not-found");
  if (found.tokens.some((t) => t.name === to)) throw new TokenRenameError(`The design system already has ${to}. Pick another name.`, "taken");
  const toRe = new RegExp(`(?<![${NAME_CHARS}])${escapeRe(to)}(?![${NAME_CHARS}])`);
  const changes: TokenRenameChange[] = [];
  const writes: Planned["writes"] = [];
  const next = new Map<string, string>();
  for (const f of tokenSourceFiles(root)) {
    next.set(f.rel, f.text);
    if (toRe.test(f.text)) {
      throw new TokenRenameError(`${to} is already used in ${f.rel}. Pick another name.`, "taken");
    }
    let text = renameTokenInText(f.text, rename, f.rel);
    // Tokens JSON (#1505): the nested key that defines the token and every `{group.name}` alias.
    if (f.rel.endsWith(".json")) {
      try {
        text = renameJsonTokenInText(text, rename.from, rename.to);
      } catch (e) {
        if (e instanceof JsonTokenError) throw new TokenRenameError(`${e.message}. Ask your agent to rename it.`, "unsupported");
        throw e;
      }
    }
    if (text === f.text) continue;
    changes.push(...changedLines(f.text, text, f.rel));
    writes.push({ abs: f.abs, text, original: f.text });
    next.set(f.rel, text);
  }
  // The tokens files must define the new name and no longer the old one.
  const names = new Set<string>();
  for (const rel of found.files) {
    let text = next.get(rel);
    try {
      text ??= readFileSync(path.join(root, rel), "utf8");
      for (const t of rel.endsWith(".json") ? parseJsonTokens(JSON.parse(text)) : parseCssTokens(text)) names.add(t.name);
    } catch {
      throw new TokenRenameError(`Renaming would break ${rel}`, "unsupported");
    }
  }
  if (names.has(from) || !names.has(to)) {
    const def = found.tokens.find((t) => t.name === from)!;
    throw new TokenRenameError(
      `${from} is defined in ${def.file} in a way Inspa can't rename (e.g. a nested JSON group). Ask your agent to rename it.`,
      "unsupported",
    );
  }
  const files = writes.map((w) => path.relative(root, w.abs).split(path.sep).join("/"));
  return { from, to, changes: changes.slice(0, max), files, truncated: changes.length > max, count: changes.length, writes };
}

/** The preview: every file and line the rename would change. Throws TokenRenameError. */
export function planTokenRename(root: string, rename: TokenRename, max = MAX_TOKEN_REFS): TokenRenamePlan {
  const { writes: _w, count: _c, ...p } = plan(root, rename, max);
  return p;
}

/** Rename the token everywhere (see the module comment). Refuses a truncated plan: TokenRenameError("too-many"). */
export async function renameToken(root: string, rename: TokenRename, max = MAX_TOKEN_REFS): Promise<TokenRenameResult> {
  const p = plan(root, rename, max);
  if (p.truncated) {
    throw new TokenRenameError(
      `Renaming ${p.from} would change more than ${max} lines (${p.count}), so Inspa won't do it partly. Ask your agent to rename it.`,
      "too-many",
    );
  }
  assertInDesignerScope(
    root,
    p.writes.map((w) => w.abs),
  );
  const done: Planned["writes"] = [];
  try {
    for (const w of p.writes) {
      await writeFileAtomic(w.abs, w.text, "utf8");
      done.push(w);
    }
  } catch (e) {
    // All or nothing: put back the files already written.
    for (const w of done) await writeFile(w.abs, w.original, "utf8").catch(() => {});
    throw e;
  }
  const { writes: _w, ...result } = p;
  return result;
}

/** History / handoff line: `Design system: renamed --blue-2 → --color-accent (5 files)`. */
export function tokenRenameStepPrompt(r: Pick<TokenRenameResult, "from" | "to" | "files">): string {
  return `Design system: renamed ${r.from} → ${r.to} (${r.files.length} ${r.files.length === 1 ? "file" : "files"})`;
}

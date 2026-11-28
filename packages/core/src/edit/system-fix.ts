/**
 * One-click design-system fixes (the Design system UX docs page), no agent: each is planned first (every line that changes,
 * the preview), then written as one session step by the caller (one Undo).
 *
 * - **snap**: hand-written values become their token: `padding: 13px` → `padding: var(--space-3)` on exactly the
 *   lines given. A line that no longer holds the value is left alone (reported in `stale`).
 * - **merge**: `--from` is folded into `--into`: every use of `--from` becomes `--into` and the declarations of
 *   `--from` (one per line, every theme) are deleted. Refused when `--into` is itself defined from `--from`.
 * - **remove**: an unused token's declarations are deleted. Refused while anything still uses it.
 * - **make-token**: a value repeated by hand becomes a new token in the CSS tokens file, and the given lines use it.
 *
 * Text edits on whole lines, like Rename (./rename-token.ts): `var()` fallbacks are never touched, `--space-1` never
 * matches `--space-10`, and a declaration Inspa can't delete on its own line (several on one line, JSON tokens) refuses
 * the fix instead of doing part of it.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { discoverTokens, loadConfig } from "../context.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { maskVars } from "../system-audit.js";
import { tokenSourceFiles } from "../token-refs.js";
import { addTokenToCss, parseNewToken, tokensWriteFile, TokenWriteError } from "../tokens-write.js";

export type SystemFixReason = "invalid" | "not-found" | "in-use" | "unsupported" | "too-many" | "nothing";

export class SystemFixError extends Error {
  constructor(
    message: string,
    readonly reason: SystemFixReason,
  ) {
    super(message);
    this.name = "SystemFixError";
  }
}

export interface FixSite {
  file: string;
  line: number;
  /** The value as written there. */
  value: string;
}

export type SystemFix =
  | { kind: "snap"; items: Array<FixSite & { token: string }> }
  | { kind: "merge"; from: string; into: string }
  | { kind: "remove"; name: string }
  | { kind: "make-token"; name: string; value: string; tokenKind?: string; items: FixSite[] };

export interface SystemFixChange {
  file: string;
  /** 0 for a line added at the end of the tokens file's block. */
  line: number;
  before: string;
  /** Null: the line is deleted. */
  after: string | null;
}

export interface SystemFixPlan {
  kind: SystemFix["kind"];
  changes: SystemFixChange[];
  files: string[];
  /** Lines given that no longer hold their value (the file changed since the audit). */
  stale: number;
  /** One line for History and the toast. */
  summary: string;
}

/** Most lines one fix changes: past this it is refused, not done partly. */
export const MAX_FIX_LINES = 400;
const MAX_ITEMS = 1000;
const TOKEN = /^--[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const NAME_CHARS = "A-Za-z0-9_-";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clip = (t: string) => (t.length > 160 ? `${t.slice(0, 157)}...` : t);
const nameRe = (name: string, flags = "g") => new RegExp(`(?<![${NAME_CHARS}])${esc(name)}(?![${NAME_CHARS}])`, flags);

function str(o: Record<string, unknown>, k: string): string {
  return typeof o[k] === "string" ? (o[k] as string).trim() : "";
}

function sites(raw: unknown, withToken: boolean): Array<FixSite & { token: string }> {
  if (!Array.isArray(raw) || !raw.length) throw new SystemFixError("Say which lines to fix", "invalid");
  if (raw.length > MAX_ITEMS) throw new SystemFixError(`At most ${MAX_ITEMS} values at once`, "too-many");
  return raw.map((x) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const file = str(o, "file");
    const value = str(o, "value");
    const token = withToken ? str(o, "token") : "";
    const line = typeof o.line === "number" && Number.isInteger(o.line) && o.line > 0 ? o.line : 0;
    if (!file || !line || !value || value.length > 120 || /[\n;{}]/.test(value)) throw new SystemFixError("Each value needs its file, line and value", "invalid");
    if (withToken && !TOKEN.test(token)) throw new SystemFixError(`"${token}" is not a token name`, "invalid");
    return { file: file.replace(/\\/g, "/"), line, value, token };
  });
}

/** Validate a fix from JSON. Throws SystemFixError("invalid"). */
export function parseSystemFix(raw: unknown): SystemFix {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  switch (o.kind) {
    case "snap":
      return { kind: "snap", items: sites(o.items, true) };
    case "merge": {
      const from = str(o, "from");
      const into = str(o, "into");
      if (!TOKEN.test(from) || !TOKEN.test(into)) throw new SystemFixError("Say which token to merge into which (--a into --b)", "invalid");
      if (from === into) throw new SystemFixError("A token can't be merged into itself", "invalid");
      return { kind: "merge", from, into };
    }
    case "remove": {
      const name = str(o, "name");
      if (!TOKEN.test(name)) throw new SystemFixError("Say which token to remove", "invalid");
      return { kind: "remove", name };
    }
    case "make-token": {
      let t;
      try {
        t = parseNewToken({ name: o.name, value: o.value, kind: o.tokenKind });
      } catch (e) {
        throw new SystemFixError((e as Error).message, "invalid");
      }
      return { kind: "make-token", name: t.name, value: t.value, ...(t.kind ? { tokenKind: t.kind } : {}), items: sites(o.items, false) };
    }
    default:
      throw new SystemFixError(`"kind" is snap, merge, remove or make-token`, "invalid");
  }
}

/**
 * `line` with `value` (outside any `var()`) replaced by `var(<token>)`: every whole occurrence on the line, colours
 * matched without case. Null when the line no longer holds it.
 */
export function snapLine(line: string, value: string, token: string): string | null {
  const masked = maskVars(line);
  const hex = /^#/.test(value);
  const re = new RegExp(`(?<![\\w.#-])${esc(value)}(?![\\w%.(-])`, hex ? "gi" : "g");
  let out = "";
  let at = 0;
  let hit = false;
  for (const m of masked.matchAll(re)) {
    const i = m.index ?? 0;
    out += line.slice(at, i) + `var(${token})`;
    at = i + m[0].length;
    hit = true;
  }
  return hit ? out + line.slice(at) : null;
}

/** Is this line exactly one declaration of `name` (`  --x: …;`), so deleting the line deletes just it? */
const soleDeclaration = (line: string, name: string) => new RegExp(`^\\s*${esc(name)}\\s*:[^;{}]*;?\\s*(/\\*.*\\*/)?\\s*$`).test(line);
const declares = (line: string, name: string) => new RegExp(`(?<![${NAME_CHARS}])["']?${esc(name)}["']?\\s*:`).test(line);

interface Planned extends SystemFixPlan {
  writes: Array<{ abs: string; text: string; original: string }>;
}

function inRoot(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) throw new SystemFixError(`${rel} is not in the project`, "invalid");
  return abs;
}

function definedNames(root: string): Map<string, string> {
  try {
    return new Map(discoverTokens(root, loadConfig(root)).tokens.map((t) => [t.name, t.file]));
  } catch {
    return new Map();
  }
}

function plan(root: string, fix: SystemFix): Planned {
  /** Each file touched: its lines as they will be (null = deleted), and the text after any line was added. */
  const next = new Map<string, { abs: string; original: string; lines: Array<string | null>; added?: string }>();
  const changes = new Map<string, SystemFixChange>();
  const open = (rel: string) => {
    let f = next.get(rel);
    if (!f) {
      const abs = inRoot(root, rel);
      let original: string;
      try {
        original = readFileSync(abs, "utf8");
      } catch {
        throw new SystemFixError(`Couldn't read ${rel}`, "not-found");
      }
      f = { abs, original, lines: original.split("\n") };
      next.set(rel, f);
    }
    return f;
  };
  /** Line `i` (0-based) of `rel` becomes `after` (null: deleted). */
  const set = (rel: string, i: number, after: string | null) => {
    const f = open(rel);
    const key = `${rel}:${i}`;
    const was = changes.get(key);
    changes.set(key, { file: rel, line: i + 1, before: was ? was.before : clip((f.lines[i] ?? "").trim()), after: after === null ? null : clip(after.trim()) });
    f.lines[i] = after;
  };
  let stale = 0;
  let summary: string;
  const defined = definedNames(root);

  const snap = (items: Array<FixSite & { token: string }>) => {
    for (const it of items) {
      const cur = open(it.file).lines[it.line - 1];
      const after = typeof cur === "string" ? snapLine(cur, it.value, it.token) : null;
      if (after === null) {
        stale++;
        continue;
      }
      set(it.file, it.line - 1, after);
    }
  };

  if (fix.kind === "snap") {
    for (const it of fix.items) if (!defined.has(it.token)) throw new SystemFixError(`The design system has no ${it.token}`, "not-found");
    snap(fix.items);
    const n = fix.items.length - stale;
    const tokens = new Set(fix.items.map((i) => i.token));
    summary = `Design system: snapped ${n} ${n === 1 ? "value" : "values"} to ${tokens.size === 1 ? [...tokens][0] : `${tokens.size} tokens`}`;
  } else if (fix.kind === "make-token") {
    if (defined.has(fix.name)) throw new SystemFixError(`The design system already has ${fix.name}`, "invalid");
    let tokensFile: string;
    try {
      tokensFile = tokensWriteFile(root);
    } catch (e) {
      throw new SystemFixError((e as Error).message, e instanceof TokenWriteError && e.reason === "no-tokens-file" ? "unsupported" : "invalid");
    }
    // The uses first (their line numbers are the audit's), then the token at the end of its group.
    snap(fix.items.map((i) => ({ ...i, token: fix.name })));
    const tf = open(tokensFile);
    tf.added = addTokenToCss(tf.lines.filter((l): l is string => l !== null).join("\n"), { name: fix.name, value: fix.value, ...(fix.tokenKind ? { kind: fix.tokenKind } : {}) });
    changes.set(`${tokensFile}:new`, { file: tokensFile, line: 0, before: "", after: `${fix.name}: ${fix.value};` });
    const n = fix.items.length - stale;
    summary = `Design system: new token ${fix.name}: ${fix.value}, used for ${n} ${n === 1 ? "value" : "values"}`;
  } else {
    const name = fix.kind === "merge" ? fix.from : fix.name;
    const file = defined.get(name);
    if (!file) throw new SystemFixError(`The design system has no ${name}`, "not-found");
    if (file.endsWith(".json") || file === "tailwind") throw new SystemFixError(`${name} is defined in ${file}, which Inspa can't edit line by line. Ask your agent.`, "unsupported");
    if (fix.kind === "merge" && !defined.has(fix.into)) throw new SystemFixError(`The design system has no ${fix.into}`, "not-found");
    const has = nameRe(name, "");
    let uses = 0;
    for (const src of tokenSourceFiles(root)) {
      if (!has.test(src.text)) continue;
      src.text.split("\n").forEach((line, i) => {
        if (!has.test(line)) return;
        if (declares(line, name)) {
          if (!soleDeclaration(line, name) || src.rel.endsWith(".json")) {
            throw new SystemFixError(`${name} is declared in ${src.rel}:${i + 1} together with other code. Ask your agent.`, "unsupported");
          }
          set(src.rel, i, null);
          return;
        }
        uses++;
        if (fix.kind !== "merge") return;
        if (declares(line, fix.into)) {
          throw new SystemFixError(`${fix.into} is defined from ${fix.from} (${src.rel}:${i + 1}). Merge ${fix.into} into ${fix.from} instead.`, "unsupported");
        }
        set(src.rel, i, line.replace(nameRe(name), fix.into));
      });
    }
    if (fix.kind === "remove" && uses) throw new SystemFixError(`${name} is still used on ${uses} ${uses === 1 ? "line" : "lines"}`, "in-use");
    summary = fix.kind === "merge" ? `Design system: merged ${fix.from} into ${fix.into} (${uses} ${uses === 1 ? "use" : "uses"})` : `Design system: removed unused ${name}`;
  }

  const writes: Planned["writes"] = [];
  for (const f of next.values()) {
    const text = f.added ?? f.lines.filter((l): l is string => l !== null).join("\n");
    if (text !== f.original) writes.push({ abs: f.abs, text, original: f.original });
  }
  if (!writes.length) throw new SystemFixError(stale ? "Those lines changed since they were checked. Check again." : "Nothing to change", "nothing");
  if (changes.size > MAX_FIX_LINES) throw new SystemFixError(`This would change ${changes.size} lines (more than ${MAX_FIX_LINES}), so Inspa won't do it partly. Ask your agent.`, "too-many");
  const list = [...changes.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { kind: fix.kind, changes: list, files: writes.map((w) => path.relative(root, w.abs).split(path.sep).join("/")), stale, summary, writes };
}
/** The preview: every line the fix changes. Throws SystemFixError. */
export function planSystemFix(root: string, fix: SystemFix): SystemFixPlan {
  const { writes: _w, ...p } = plan(root, fix);
  return p;
}

/** Make the fix (all files or none). Throws SystemFixError. */
export async function applySystemFix(root: string, fix: SystemFix): Promise<SystemFixPlan> {
  const p = plan(root, fix);
  assertInDesignerScope(root, p.writes.map((w) => w.abs));
  const done: Planned["writes"] = [];
  try {
    for (const w of p.writes) {
      await writeFileAtomic(w.abs, w.text, "utf8");
      done.push(w);
    }
  } catch (e) {
    for (const w of done) await writeFile(w.abs, w.original, "utf8").catch(() => {});
    throw e;
  }
  const { writes: _w, ...result } = p;
  return result;
}

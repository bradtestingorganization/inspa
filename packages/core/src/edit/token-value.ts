/**
 * Edit a token's value (#423): the Tokens tab's **Edit** → **Keep** writes a new value
 * for an existing design token into the project's CSS tokens file.
 *
 * Exactly one declaration changes: the token's first declaration inside a `:root` block
 * (else its first declaration anywhere, e.g. in `html { … }`), and only its value, so
 * the indentation, comments, `!important` and every other line stay as they were.
 * A token defined only in a tokens JSON file (W3C `$value`, flat or nested) is edited there
 * the same way, one value spliced in place (#1505, ./token-json.ts). A token defined
 * anywhere else (a TS theme object) can't be edited here: `TokenValueError("not-css")`.
 *
 * Callers record the write as one `tokens` session step (one Undo).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { formatColourLike } from "./colour-notation.js";
import { discoverTokens, loadConfig } from "../context.js";
import { parseNewToken, TokenWriteError } from "../tokens-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { BASE_MODE, scanCssTokenDeclarations, type TokenBlock, type TokenDeclaration } from "../token-themes.js";
import { JsonTokenError, scanJsonTokens, setJsonTokenValue } from "./token-json.js";
import { resolverWritePlan, writeResolverToken } from "./token-resolver-write.js";
import { generatedRefusal, tokenSourcePlan, writeTokenToSource } from "./token-source.js";

/** `read-only`: a token only a multi-modifier DTCG resolver (brand × theme) defines (TK-7, #1695). */
export type TokenValueReason = "invalid" | "not-found" | "not-css" | "no-mode" | "generated" | "read-only";

export class TokenValueError extends Error {
  constructor(
    message: string,
    readonly reason: TokenValueReason,
  ) {
    super(message);
    this.name = "TokenValueError";
  }
}

export interface TokenValueEdit {
  /** The custom property, e.g. `--color-primary`. */
  name: string;
  /** Its new value, e.g. `#ff3366`, `rgb(1 2 3)`, `1.25rem` or `var(--color-brand)`. */
  value: string;
  /**
   * The mode (theme) to change: `base` (the `:root` / `@theme` value), a theme id (`dark`, `light`,
   * `ocean`, …) or `all` (every mode's declaration). Absent: the pre-mode behaviour (the first
   * `:root` declaration). See {@link setTokenModeValueInCss}.
   */
  mode?: string;
}

/** `mode: "all"`: write the value into every mode's declaration of the token. */
export const ALL_MODES = "all";

const MODE = /^[A-Za-z0-9_-]{1,64}$/;

/** Validate a `TokenValueEdit` from JSON (same rules as a new token's name and value; `mode` optional). */
export function parseTokenValueEdit(raw: unknown): TokenValueEdit {
  let edit: TokenValueEdit;
  try {
    const t = parseNewToken(raw);
    edit = { name: t.name, value: t.value };
  } catch (e) {
    if (e instanceof TokenWriteError) throw new TokenValueError(e.message, "invalid");
    throw e;
  }
  const mode = (raw as Record<string, unknown>).mode;
  if (mode === undefined || mode === null || mode === "") return edit;
  if (typeof mode !== "string" || !MODE.test(mode)) {
    throw new TokenValueError(`"mode" is a theme id (letters, digits, - and _), "base" or "all"`, "invalid");
  }
  // `default` (the UI's name for the base value) is `base`.
  return { ...edit, mode: mode === "default" ? BASE_MODE : mode };
}

/** Ranges of comments and quoted strings in `css`, so matches inside them are skipped. */
function opaqueRanges(css: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end < 0 ? css.length : end + 2;
      out.push([i, stop]);
      i = stop - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
      out.push([i, j + 1]);
      i = j;
    }
  }
  return out;
}

interface Decl {
  /** Where the value starts (after `:` and spaces) and ends (before `!important`, spaces and `;`). */
  start: number;
  end: number;
  value: string;
  inRoot: boolean;
}

/** Every declaration of `name` in `css` (outside comments and strings). */
function declarations(css: string, name: string): Decl[] {
  const skip = opaqueRanges(css);
  const inside = (i: number) => skip.some(([a, b]) => i >= a && i < b);
  const esc = name.replace(/[-]/g, "\\-");
  const re = new RegExp(`(?<![A-Za-z0-9_-])${esc}\\s*:`, "g");
  const out: Decl[] = [];
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (inside(m.index)) continue;
    // The declaration must be inside a block: the nearest unmatched `{` before it.
    let depth = 0;
    let open = -1;
    for (let i = m.index - 1; i >= 0; i--) {
      if (inside(i)) continue;
      if (css[i] === "}") depth++;
      else if (css[i] === "{") {
        if (depth === 0) {
          open = i;
          break;
        }
        depth--;
      }
    }
    if (open < 0) continue;
    // The selector of that block: back to the previous `}`, `{` or `;`.
    let s = open - 1;
    while (s >= 0 && !"{};".includes(css[s]!)) s--;
    const selector = css
      .slice(s + 1, open)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim();
    // The value: to the `;` (or the block's `}`) outside parentheses, strings and comments.
    let i = m.index + m[0].length;
    while (i < css.length && /[ \t]/.test(css[i]!)) i++;
    const start = i;
    let paren = 0;
    let end = -1;
    for (; i < css.length; i++) {
      if (inside(i)) continue;
      const ch = css[i];
      if (ch === "(") paren++;
      else if (ch === ")") paren--;
      else if ((ch === ";" || ch === "}") && paren <= 0) {
        end = i;
        break;
      }
    }
    if (end < 0) end = css.length;
    let raw = css.slice(start, end);
    // Keep `!important`, trailing spaces/comments where they are.
    const tail = /(\s*!important)?(\s|\/\*[\s\S]*?\*\/)*$/.exec(raw);
    if (tail) raw = raw.slice(0, raw.length - tail[0].length);
    out.push({ start, end: start + raw.length, value: raw.trim(), inRoot: /(^|,)\s*:root\s*(,|$)/.test(selector) });
  }
  return out;
}

/** The token's current value in `css` (the declaration `setTokenValueInCss` would change), or null. */
export function tokenValueInCss(css: string, name: string): string | null {
  const ds = declarations(css, name);
  const d = ds.find((x) => x.inRoot) ?? ds[0];
  return d ? d.value : null;
}

/**
 * `css` with the token's value replaced: exactly one declaration changes (its first one in
 * a `:root` block, else its first one anywhere). A colour keeps the declaration's notation and
 * precision ({@link formatColourLike}, TK-5). Throws TokenValueError("not-found").
 */
export function setTokenValueInCss(css: string, name: string, value: string): string {
  const ds = declarations(css, name);
  const d = ds.find((x) => x.inRoot) ?? ds[0];
  if (!d) throw new TokenValueError(`${name} isn't declared in this tokens file`, "not-found");
  return css.slice(0, d.start) + formatColourLike(d.value, value) + css.slice(d.end);
}

export interface TokenValueResult extends TokenValueEdit {
  /** The value before the edit. */
  previous: string;
  /** Root-relative CSS tokens file that was changed (the first one, for `mode: "all"`). */
  tokensFile: string;
  /** With a `mode`: every file that changed (`all` can change a light file and a dark file). */
  files?: string[];
  /** TK-4 (#1693): the edit went to the source (`tokensFile`); these built files were spliced to match. */
  generated?: string[];
  /** TK-4: shown once, e.g. "Saved to tokens/tokens.json. src/tokens.css is generated; run your token build to regenerate it." */
  notice?: string;
}

/** The root-relative CSS tokens file that declares `name`. Throws TokenValueError. */
export function tokenValueFile(root: string, name: string): string {
  let found: { files: string[]; tokens: Array<{ name: string; file: string }> };
  try {
    found = discoverTokens(root, loadConfig(root));
  } catch (err) {
    throw new TokenValueError((err as Error).message, "not-found");
  }
  const defs = found.tokens.filter((t) => t.name === name);
  if (!defs.length) throw new TokenValueError(`The design system has no ${name}`, "not-found");
  const css = defs.find((t) => t.file.endsWith(".css"));
  if (!css) {
    throw new TokenValueError(
      `${name} is defined in ${defs[0]!.file}, not a CSS tokens file, so it can't be edited here. Ask your agent to change it.`,
      "not-css",
    );
  }
  return css.file;
}

/** The declarations of `name` that a write to `mode` changes in one file's scan (empty: none there). */
function modeTargets(decls: readonly TokenDeclaration[], mode: string): TokenDeclaration[] {
  if (mode === ALL_MODES) return decls.filter((d) => d.modes.length > 0);
  // Within a file the last declaration in a place wins the cascade: that is the one shown, and changed.
  const own = decls.filter((d) => d.modes.includes(mode));
  if (own.length) return [own[own.length - 1]!];
  return [];
}

/** `mode: "light"` with no light declaration means the base value (what light shows). */
const fallbackMode = (mode: string) => (mode === "light" ? BASE_MODE : null);

/** The block a new `mode` declaration goes in: the first one that sets exactly that mode (`:root` for base). */
function modeBlock(blocks: readonly TokenBlock[], mode: string): TokenBlock | undefined {
  const only = blocks.filter((b) => b.modes.length === 1 && b.modes[0] === mode);
  return only[0];
}

/** `css` with `name: value;` added at the end of `block`, in the indentation of its last declaration. */
function insertIntoBlock(css: string, block: TokenBlock, decls: readonly TokenDeclaration[], name: string, value: string): string {
  const inside = decls.filter((d) => d.start > block.open && d.end < block.close);
  const last = inside[inside.length - 1];
  if (last) {
    const lineStart = css.lastIndexOf("\n", last.start) + 1;
    const indent = /^[ \t]*/.exec(css.slice(lineStart))![0];
    // After the last declaration's `;` (and a comment on the same line).
    const semi = css.indexOf(";", last.end);
    const after = semi >= 0 && semi < block.close ? semi + 1 : last.end;
    const eol = css.indexOf("\n", after);
    const rest = css.slice(after, eol < 0 || eol > block.close ? block.close : eol);
    const at = /^\s*\/\*.*\*\/\s*$/.test(rest) ? after + rest.length : after;
    const semiNeeded = semi >= 0 && semi < block.close ? "" : ";";
    return `${css.slice(0, at)}${semiNeeded}\n${indent}${name}: ${value};${css.slice(at)}`;
  }
  const lineStart = css.lastIndexOf("\n", block.open) + 1;
  const indent = `${/^[ \t]*/.exec(css.slice(lineStart))![0]}  `;
  const before = css.slice(0, block.close).replace(/\s*$/, "");
  const closeIndent = indent.slice(2);
  return `${before}\n${indent}${name}: ${value};\n${closeIndent}${css.slice(block.close)}`;
}

/**
 * `css` with the token's value in one mode replaced (#5, the competitor audit): `base` is the
 * `:root` / `html` / `@theme` declaration, a theme id the declaration in that theme's block
 * (`[data-theme="dark"]`, `.dark`, `@media (prefers-color-scheme: dark) { :root }`, Tailwind's
 * `@variant dark`), `all` every declaration in a known mode. Only those values change. A mode
 * with no declaration of the token gets one, appended to the first block of that mode in the
 * file; `light` with neither falls back to the base value. Throws TokenValueError("no-mode")
 * when the file has no place for that mode, and ("not-found") for `all` with no declaration.
 * A colour keeps each declaration's own notation and precision ({@link formatColourLike}, TK-5);
 * a new declaration is written like the token's base value.
 */
export function setTokenModeValueInCss(css: string, name: string, value: string, mode: string): string {
  const scan = scanCssTokenDeclarations(css);
  const decls = scan.declarations.filter((d) => d.name === name);
  let targets = modeTargets(decls, mode);
  const fb = fallbackMode(mode);
  if (!targets.length && fb) targets = modeTargets(decls, fb);
  if (!targets.length) {
    if (mode === ALL_MODES) throw new TokenValueError(`${name} isn't declared in this tokens file`, "not-found");
    const block = modeBlock(scan.blocks, mode) ?? (fb ? modeBlock(scan.blocks, fb) : undefined);
    if (!block) throw new TokenValueError(`This tokens file has no ${mode} block for ${name}; nothing was written`, "no-mode");
    const base = modeTargets(decls, BASE_MODE)[0];
    return insertIntoBlock(css, block, scan.declarations, name, base ? formatColourLike(base.value, value) : value);
  }
  let out = css;
  for (const d of [...targets].sort((a, b) => b.start - a.start)) out = out.slice(0, d.start) + formatColourLike(d.value, value) + out.slice(d.end);
  return out;
}

/** Where one mode of a token is declared: its value, file and line. */
export interface TokenModeSource {
  /** `base` or a theme id. */
  mode: string;
  value: string;
  /** Root-relative tokens file (CSS, or JSON for a JSON token). */
  file: string;
  line: number;
}

/** The CSS tokens files, root-relative, in discovery order. */
function cssTokenFiles(root: string): string[] {
  try {
    return discoverTokens(root, loadConfig(root)).files.filter((f) => f.endsWith(".css"));
  } catch (err) {
    throw new TokenValueError((err as Error).message, "not-found");
  }
}

/**
 * Each mode's declaration of `name` across the CSS tokens files, the way discovery merges them:
 * the first file to set a mode wins it, and within a file the last declaration in that place.
 * Base first, then themes in first-seen order.
 */
export async function tokenModeSources(root: string, name: string): Promise<TokenModeSource[]> {
  const out = new Map<string, TokenModeSource>();
  const json = jsonTokenFile(root, name);
  if (json) {
    // A token defined in tokens JSON keeps every mode in that one file (#1505).
    try {
      const text = await readFile(path.join(root, json), "utf8");
      for (const d of scanJsonTokens(text).declarations) {
        if (d.name === name && !out.has(d.mode)) out.set(d.mode, { mode: d.mode, value: d.value, file: json, line: d.line });
      }
    } catch {
      /* unreadable: no sources */
    }
  }
  for (const file of cssTokenFiles(root)) {
    let css: string;
    try {
      css = await readFile(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    const inFile = new Map<string, TokenModeSource>();
    for (const d of scanCssTokenDeclarations(css).declarations) {
      if (d.name !== name) continue;
      for (const mode of d.modes) inFile.set(mode, { mode, value: d.value, file, line: d.line });
    }
    for (const [mode, s] of inFile) if (!out.has(mode)) out.set(mode, s);
  }
  const base = out.get(BASE_MODE);
  return [...(base ? [base] : []), ...[...out.values()].filter((s) => s.mode !== BASE_MODE)];
}

/**
 * Write a value into one mode of a token (or `all`) across the CSS tokens files: the file that
 * holds that mode's declaration (first file wins, as discovery merges them), else the first file
 * with a block for the mode, the token's own file first. One file per mode; `all` may change several.
 */
async function setTokenModeValue(root: string, edit: TokenValueEdit & { mode: string }): Promise<TokenValueResult> {
  const own = tokenValueFile(root, edit.name);
  const files = [own, ...cssTokenFiles(root).filter((f) => f !== own)];
  const texts = new Map<string, string>();
  for (const f of files) {
    try {
      texts.set(f, await readFile(path.join(root, f), "utf8"));
    } catch {
      /* a file that vanished: skip */
    }
  }
  const scans = new Map([...texts].map(([f, css]) => [f, scanCssTokenDeclarations(css)]));
  const declsIn = (f: string) => scans.get(f)!.declarations.filter((d) => d.name === edit.name);
  // Discovery order for "first file wins" (the own file is the base's, so it is first anyway for base).
  const ordered = cssTokenFiles(root).filter((f) => texts.has(f));
  const changes: Array<{ file: string; previous: string }> = [];
  const writes = new Map<string, string>();
  const write = (f: string, mode: string) => {
    writes.set(f, setTokenModeValueInCss(writes.get(f) ?? texts.get(f)!, edit.name, edit.value, mode));
  };
  if (edit.mode === ALL_MODES) {
    // The token's own (base) file first, so it is the reported `tokensFile`.
    for (const f of files.filter((x) => texts.has(x))) {
      const ts = modeTargets(declsIn(f), ALL_MODES);
      if (!ts.length) continue;
      changes.push({ file: f, previous: ts[0]!.value });
      write(f, ALL_MODES);
    }
    if (!changes.length) throw new TokenValueError(`${edit.name} isn't declared in a CSS tokens file`, "not-found");
  } else {
    const fb = fallbackMode(edit.mode);
    const holder = (mode: string) => ordered.find((f) => modeTargets(declsIn(f), mode).length > 0);
    const at = holder(edit.mode) ?? (fb ? holder(fb) : undefined);
    if (at) {
      const ts = modeTargets(declsIn(at), edit.mode);
      changes.push({ file: at, previous: (ts.length ? ts : modeTargets(declsIn(at), fb!))[0]!.value });
      write(at, edit.mode);
    } else {
      // No declaration of that mode yet: add one to a block of that mode, the token's own file first.
      const hasBlock = (f: string) => !!modeBlock(scans.get(f)!.blocks, edit.mode) || (!!fb && !!modeBlock(scans.get(f)!.blocks, fb));
      const target = files.filter((f) => texts.has(f)).find(hasBlock);
      if (!target) {
        throw new TokenValueError(
          `${edit.name} has no ${edit.mode} value, and no tokens file has a ${edit.mode} block to add one to. Nothing was written.`,
          "no-mode",
        );
      }
      // What that mode showed before: the inherited base value.
      const base = ordered.map((f) => modeTargets(declsIn(f), BASE_MODE)[0]).find(Boolean);
      changes.push({ file: target, previous: base?.value ?? "" });
      write(target, edit.mode);
    }
  }
  const abs = [...writes].filter(([f, next]) => next !== texts.get(f)).map(([f]) => path.join(root, f));
  if (abs.length) assertInDesignerScope(root, abs);
  for (const [f, next] of writes) if (next !== texts.get(f)) await writeFileAtomic(path.join(root, f), next, "utf8");
  const files_ = [...new Set(changes.map((c) => c.file))];
  // The value as written (a colour in the previous value's notation), so History says what the file says.
  const previous = changes[0]!.previous;
  const value = previous ? formatColourLike(previous, edit.value) : edit.value;
  return { name: edit.name, value, mode: edit.mode, previous, tokensFile: files_[0]!, files: files_ };
}

/**
 * Write `edit.value` as the token's value in its CSS tokens file (see the module comment). With
 * `edit.mode`, only that mode's declaration (or every mode's, `all`) changes: see
 * {@link setTokenModeValueInCss}.
 */
export async function setTokenValue(root: string, edit: TokenValueEdit): Promise<TokenValueResult> {
  // TK-7 (#1695): a token a DTCG resolver's files define is edited in the file of that mode's context.
  const resolved = resolverWritePlan(root, edit);
  if (resolved) return writeResolverToken(root, resolved, edit);
  // TK-4 (#1693): a token declared in generated CSS is edited in its JSON source (and the built file spliced to match).
  const plan = tokenSourcePlan(root, edit.name);
  if (plan?.kind === "refuse") throw new TokenValueError(generatedRefusal(edit.name, plan), "generated");
  if (plan) {
    try {
      const r = await writeTokenToSource(root, plan, edit);
      return { ...edit, previous: r.previous, tokensFile: r.source, files: r.files, generated: r.generated, notice: r.notice };
    } catch (e) {
      if (e instanceof JsonTokenError)
        throw new TokenValueError(e.message, e.reason === "no-mode" ? "no-mode" : e.reason === "not-found" ? "not-found" : "invalid");
      throw e;
    }
  }
  const json = jsonTokenFile(root, edit.name);
  if (json) return setJsonFileTokenValue(root, json, edit);
  if (edit.mode) return setTokenModeValue(root, { ...edit, mode: edit.mode });
  const tokensFile = tokenValueFile(root, edit.name);
  const abs = path.join(root, tokensFile);
  const css = await readFile(abs, "utf8");
  const previous = tokenValueInCss(css, edit.name);
  const next = setTokenValueInCss(css, edit.name, edit.value);
  if (next !== css) assertInDesignerScope(root, [abs]);
  if (next !== css) await writeFileAtomic(abs, next, "utf8");
  // The value as written (a colour in the previous value's notation), so History says what the file says.
  return { ...edit, value: previous ? formatColourLike(previous, edit.value) : edit.value, previous: previous ?? "", tokensFile };
}

/** The root-relative tokens JSON file that defines `name`, when no CSS tokens file does (else null). */
function jsonTokenFile(root: string, name: string): string | null {
  let found: ReturnType<typeof discoverTokens>;
  try {
    found = discoverTokens(root, loadConfig(root));
  } catch {
    return null;
  }
  const def = found.tokens.find((t) => t.name === name);
  if (!def || !def.file.endsWith(".json")) return null;
  return def.file;
}

/** {@link setTokenValue} for a token defined in a tokens JSON file: one value spliced in place (#1505). */
async function setJsonFileTokenValue(root: string, file: string, edit: TokenValueEdit): Promise<TokenValueResult> {
  const abs = path.join(root, file);
  const text = await readFile(abs, "utf8");
  const decls = scanJsonTokens(text).declarations.filter((d) => d.name === edit.name);
  const mode = edit.mode ?? BASE_MODE;
  const modes = mode === ALL_MODES ? decls.map((d) => d.mode) : [mode];
  const prev = decls.find((d) => d.mode === modes[0]) ?? decls.find((d) => d.mode === BASE_MODE);
  let next = text;
  try {
    for (const m of modes) next = setJsonTokenValue(next, edit.name, edit.value, m);
  } catch (e) {
    if (e instanceof JsonTokenError)
      throw new TokenValueError(e.message, e.reason === "no-mode" ? "no-mode" : e.reason === "not-found" ? "not-found" : "invalid");
    throw e;
  }
  if (next !== text) {
    assertInDesignerScope(root, [abs]);
    await writeFileAtomic(abs, next, "utf8");
  }
  return { ...edit, previous: prev?.value ?? "", tokensFile: file, ...(edit.mode ? { files: [file] } : {}) };
}

/** History / handoff line: `Design system: --color-primary #2563eb → #ff3366`. */
export function tokenValueStepPrompt(r: Pick<TokenValueResult, "name" | "previous" | "value" | "mode">): string {
  const mode = r.mode ? ` (${r.mode === ALL_MODES ? "all modes" : r.mode})` : "";
  return `Design system: ${r.name}${mode} ${r.previous} → ${r.value}`;
}

/**
 * Make token (#409): promote an off-system value to a new design token.
 *
 * The Inspector's **Make token** turns a raw value (a new brand colour, a new spacing
 * step) into a custom property in the project's CSS tokens file, placed next to the
 * tokens of the same kind, and the selected element then uses `var(--name)`.
 *
 * The token is written by the edit job itself (`runEdit`'s `token` option), after its
 * "before" snapshot, so the tokens file and the component file change in one session
 * step: one History entry, one Undo for both. `checkNewToken` is the dry run the
 * `GET /api/make-token` endpoint answers with, so the UI can say which file gets the
 * token (or why nothing can be written) before anything changes.
 *
 * The tokens file is found like the font library's (`fontTokensFile`): tokens.css,
 * theme.css, *.tokens.css, or the first `.css` named in `inspa.config.json` "tokens".
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { discoverTokens, loadConfig } from "./context.js";
import { assertInDesignerScope } from "./designer-scope.js";
import { formatNewColourLike } from "./edit/colour-notation.js";
import { addJsonToken, JsonTokenError } from "./edit/token-json.js";

export type TokenWriteReason = "invalid" | "exists" | "no-tokens-file";

export class TokenWriteError extends Error {
  constructor(
    message: string,
    readonly reason: TokenWriteReason,
  ) {
    super(message);
    this.name = "TokenWriteError";
  }
}

export interface NewToken {
  /** The custom property, e.g. `--color-brand-2`. */
  name: string;
  /** Its value, e.g. `#ff3366` or `20px`. */
  value: string;
  /** The Inspector field kind the value came from (`color`, `spacing`, …): helps placement. */
  kind?: string;
}

const NAME = /^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const MAX_VALUE = 200;

/** Why `name` can't be a new token's name (format only), or null when it can. */
export function tokenNameProblem(name: string): string | null {
  if (!name.startsWith("--")) return "A token name starts with -- (e.g. --color-brand-2)";
  if (!NAME.test(name)) return "Use letters, digits, - and _ after the -- (up to 64 characters)";
  return null;
}

/**
 * Why `value` can't be written as a token's value in a tokens file, or null when it can. The one check every write
 * of a value into tokens CSS goes through (a new token here, and a Figma value that is new, changed or per mode in
 * `figma-tokens.ts`, #1325): a `;`, brace, line break or comment marker would end the declaration and let the value
 * write rules of its own.
 */
export function tokenValueProblem(value: string): string | null {
  if (!value.trim()) return "The token needs a value";
  if (value.length > MAX_VALUE || /[;{}\n\r]|\/\*|\*\//.test(value)) {
    return "That value can't go in a tokens file (no ; { } or comments, at most 200 characters)";
  }
  return null;
}

/** Validate a `NewToken` from JSON. Throws TokenWriteError("invalid"). */
export function parseNewToken(raw: unknown): NewToken {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const problem = tokenNameProblem(name);
  if (problem) throw new TokenWriteError(problem, "invalid");
  const value = typeof r.value === "string" ? r.value.trim() : "";
  const valueProblem = tokenValueProblem(value);
  if (valueProblem) throw new TokenWriteError(valueProblem, "invalid");
  if (new RegExp(`var\\(\\s*${name}\\s*[,)]`).test(value)) throw new TokenWriteError("A token can't refer to itself", "invalid");
  const kind = typeof r.kind === "string" && /^[a-z-]{1,32}$/.test(r.kind) ? r.kind : undefined;
  return { name, value, ...(kind ? { kind } : {}) };
}

/** Name prefixes that mark a token of each Inspector field kind (first one is the default). */
const KIND_PREFIXES: Record<string, string[]> = {
  color: ["--color-", "--colour-", "--bg-", "--fg-"],
  spacing: ["--space-", "--spacing-", "--gap-", "--size-"],
  size: ["--size-", "--space-", "--spacing-"],
  radius: ["--radius-", "--rounded-"],
  "font-size": ["--font-size-", "--text-"],
  "font-weight": ["--font-weight-", "--weight-"],
  "line-height": ["--line-height-", "--leading-"],
  "letter-spacing": ["--letter-spacing-", "--tracking-"],
  "font-family": ["--font-"],
  shadow: ["--shadow-", "--elevation-"],
  opacity: ["--opacity-", "--alpha-"],
  border: ["--border-"],
};

/** The default name prefix for a field kind: `color` → `--color-`. */
export function tokenPrefix(kind: string | undefined): string {
  return (kind && KIND_PREFIXES[kind]?.[0]) || "--token-";
}

/** `--font-size-xxl` → [`--font-size-`, `--font-`]: the name's own prefixes, longest first. */
function namePrefixes(name: string): string[] {
  const parts = name.slice(2).split("-");
  const out: string[] = [];
  for (let n = parts.length - 1; n >= 1; n--) out.push(`--${parts.slice(0, n).join("-")}-`);
  return out;
}

/** Index of the `}` closing the block whose `{` is at `open`, or -1. */
function closingBrace(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * The tokens CSS with `token` added to the first `:root { … }` block (else the first Tailwind v4
 * `@theme { … }` block): right after the
 * last declaration of the same kind (a token sharing the new name's prefix, e.g.
 * `--color-`, or the kind's usual prefixes), else at the end of the block. No `:root`
 * block: a new one at the end. Throws TokenWriteError("exists") when the name is
 * already declared anywhere in the file. A colour placed next to a colour token is written
 * in that token's notation and precision (TK-5, {@link formatNewColourLike}).
 */
export function addTokenToCss(css: string, token: NewToken): string {
  return placeTokenInCss(css, token).css;
}

/** {@link addTokenToCss}, and the value as it was written (a colour in its neighbour's notation). */
function placeTokenInCss(css: string, token: NewToken): { css: string; value: string } {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const esc = token.name.replace(/[-]/g, "\\-");
  if (new RegExp(`(?<![A-Za-z0-9_-])${esc}\\s*:`).test(stripped)) {
    throw new TokenWriteError(`The design system already has ${token.name}`, "exists");
  }
  // A Tailwind v4 stylesheet with no `:root` keeps its tokens in `@theme { … }` (#1505).
  const root = /:root\s*\{/.exec(css) ?? /@theme\b[^{;]*\{/.exec(stripped === css ? css : css.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length)));
  if (!root)
    return {
      css: `${css.replace(/\s*$/, "\n")}\n:root {\n  ${token.name}: ${token.value};\n}\n`,
      value: token.value,
    };
  const open = root.index + root[0].length - 1;
  const close = closingBrace(css, open);
  if (close < 0) throw new TokenWriteError("Couldn't find the end of the :root block in the tokens file", "invalid");

  // Declarations directly in the block (nested blocks skipped), with where each ends.
  const decls: Array<{
    name: string;
    end: number;
    indent: string;
    value: string;
  }> = [];
  const re = /(^|\n)([ \t]*)(--[A-Za-z0-9_-]+)\s*:/g;
  re.lastIndex = open + 1;
  for (let m = re.exec(css); m && m.index < close; m = re.exec(css)) {
    const start = m.index + m[1]!.length;
    // The declaration ends at the `;` outside strings and parentheses.
    let depth = 0;
    let end = -1;
    for (let i = start; i < close; i++) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        const q = css.indexOf(ch, i + 1);
        if (q < 0) break;
        i = q;
      } else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === ";" && depth <= 0) {
        end = i + 1;
        break;
      }
    }
    if (end < 0) break;
    decls.push({
      name: m[3]!,
      end,
      indent: m[2]!,
      value: css.slice(m.index + m[0].length, end - 1).trim(),
    });
    re.lastIndex = end;
  }
  const prefixes = [...namePrefixes(token.name), ...(token.kind ? (KIND_PREFIXES[token.kind] ?? []) : [])];
  for (const p of prefixes) {
    const same = decls.filter((d) => d.name.startsWith(p));
    if (!same.length) continue;
    const last = same[same.length - 1]!;
    // Keep a trailing comment on the same line with its declaration.
    const eol = css.indexOf("\n", last.end);
    const lineRest = css.slice(last.end, eol < 0 ? close : Math.min(eol, close));
    const at = /^\s*\/\*.*\*\/\s*$/.test(lineRest) ? last.end + lineRest.length : last.end;
    const value = formatNewColourLike(last.value, token.value);
    return {
      css: `${css.slice(0, at)}\n${last.indent}${token.name}: ${value};${css.slice(at)}`,
      value,
    };
  }
  const indent = decls[0]?.indent ?? "  ";
  const before = css.slice(0, close).replace(/\s*$/, "");
  return {
    css: `${before}\n${indent}${token.name}: ${token.value};\n${css.slice(close)}`,
    value: token.value,
  };
}

/** The project's CSS tokens file a new token goes in (root-relative). Throws TokenWriteError("no-tokens-file"). */
export function tokensWriteFile(root: string): string {
  let files: string[];
  try {
    files = discoverTokens(root, loadConfig(root)).files;
  } catch (err) {
    throw new TokenWriteError((err as Error).message, "no-tokens-file");
  }
  // A project whose tokens live only in token JSON gets the new token there (#1505).
  const css = files.find((f) => f.endsWith(".css")) ?? files.find((f) => f.endsWith(".json"));
  if (!css) {
    throw new TokenWriteError(
      'Making a token needs a CSS tokens file (tokens.css, theme.css or *.tokens.css, or one named in inspa.config.json "tokens"). Nothing was written.',
      "no-tokens-file",
    );
  }
  return css;
}

/** `text` (the tokens file `file`) with `token` added in that file's own format: CSS / Tailwind `@theme`, or token JSON. */
function addToTokensFile(file: string, text: string, token: NewToken): { css: string; value: string } {
  if (!file.endsWith(".json")) return placeTokenInCss(text, token);
  try {
    return {
      css: addJsonToken(text, token.name, token.value),
      value: token.value,
    };
  } catch (e) {
    if (e instanceof JsonTokenError) throw new TokenWriteError(e.message, /already/.test(e.message) ? "exists" : "invalid");
    throw e;
  }
}

/** Every token name the project already has (in any tokens file, CSS or JSON). */
function existingNames(root: string): Set<string> {
  try {
    return new Set(discoverTokens(root, loadConfig(root)).tokens.map((t) => t.name));
  } catch {
    return new Set();
  }
}

/**
 * Dry run: where `token` would go, or why it can't. Throws TokenWriteError; writes nothing.
 * With `token` undefined only the tokens file is checked.
 */
export function checkNewToken(root: string, token?: NewToken): { tokensFile: string } {
  const tokensFile = tokensWriteFile(root);
  if (token) {
    if (existingNames(root).has(token.name)) throw new TokenWriteError(`The design system already has ${token.name}`, "exists");
    addToTokensFile(tokensFile, readFileSync(path.join(root, tokensFile), "utf8"), token);
  }
  return { tokensFile };
}

export interface WriteTokenResult extends NewToken {
  /** Root-relative tokens file that got the token. */
  tokensFile: string;
}

/** Add `token` to the project's tokens file (see the module comment). */
export async function writeToken(root: string, token: NewToken): Promise<WriteTokenResult> {
  const tokensFile = tokensWriteFile(root);
  if (existingNames(root).has(token.name)) throw new TokenWriteError(`The design system already has ${token.name}`, "exists");
  const abs = path.join(root, tokensFile);
  const next = addToTokensFile(tokensFile, await readFile(abs, "utf8"), token);
  assertInDesignerScope(root, [abs]);
  await writeFileAtomic(abs, next.css, "utf8");
  // The value as written (a colour in its neighbour's notation, TK-5), so History and the agent see the file's text.
  return { ...token, value: next.value, tokensFile };
}

/** What the agent is told when the edit made a token: use it, don't add it again. */
export function tokenAgentNote(r: Pick<WriteTokenResult, "name" | "value" | "tokensFile">): string {
  return (
    `Inspa has already added the design token \`${r.name}: ${r.value}\` to ${r.tokensFile} for this edit. ` +
    `Use var(${r.name}) for that value; don't add or change the token yourself.`
  );
}

/** The session step / History label for a token added from the Tokens tab's + New token (#494). */
export function newTokenStepPrompt(r: Pick<WriteTokenResult, "name" | "value">): string {
  return `Design system: new token ${r.name}: ${r.value}`;
}

/**
 * Add variant (#455): the structured context for "add a `ghost` value to `<Button variant>`".
 *
 * {@link addVariantContext} reads the component (its file, the union-typed prop, the
 * stylesheets it imports) and the project's tokens; {@link addVariantPrompt} turns that
 * into the one agent edit's prompt, which goes through the ordinary edit path (`POST
 * /api/edit`), so it is one session step in History and one Undo. The prompt carries
 * `- add-variant <key>: <value>` lines that {@link parseAddVariant} reads back, so the
 * FakeAgent can make the edit deterministically ({@link addUnionMember} and
 * {@link copyVariantRules}).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { componentDetail, cssImportsIn } from "./components.js";
import { cvaKinds } from "./library.js";
import { discoverTokens, type InspaConfig, loadConfig, resolveInsideRoot } from "./context.js";

export type AddVariantReason = "invalid" | "not-found" | "no-prop" | "exists" | "no-base";

export class AddVariantError extends Error {
  constructor(
    message: string,
    readonly reason: AddVariantReason,
  ) {
    super(message);
    this.name = "AddVariantError";
  }
}

export interface AddVariantRequest {
  /** The component id `GET /api/components/:id` takes: `Name`, or `file#Name`. */
  component: string;
  /** The union-typed prop, e.g. `variant`. */
  prop: string;
  /** The new value, e.g. `ghost`. */
  value: string;
  /** The existing value to start from (default: the prop's default, else its first value). */
  base?: string;
  /** What the new variant should look like, in the designer's words. */
  description: string;
}

export interface AddVariantContext {
  component: string;
  /** The component's file, relative to root (POSIX). */
  file: string;
  line: number;
  /** `file:line:1`, the selection the edit runs on (the component's definition). */
  src: string;
  prop: string;
  /** The prop's current values. */
  values: string[];
  value: string;
  base: string;
  description: string;
  /** Local stylesheets the component imports (relative to root, POSIX). */
  stylesheets: string[];
  /** The project's tokens (capped at {@link MAX_VARIANT_TOKENS}). */
  tokens: Array<{ name: string; value: string }>;
}

/** Tokens listed in the prompt at most (the agent context has the full set anyway). */
export const MAX_VARIANT_TOKENS = 80;
const MAX_DESCRIPTION = 300;

/** Why `value` can't be a variant name, or null: a short identifier (`ghost`, `compact`, `danger-soft`). */
export function variantNameProblem(value: string): string | null {
  if (!value.trim()) return "Give the new variant a name";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(value)) return "Use letters, digits, - or _ (starting with a letter), up to 40 characters";
  return null;
}

/** One line, at most 300 characters: the designer's description can't add prompt lines of its own. */
export function cleanDescription(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MAX_DESCRIPTION ? `${one.slice(0, MAX_DESCRIPTION - 1)}…` : one;
}

const toPosix = (p: string) => p.split(path.sep).join("/");

/** Read the component and tokens and check the request. Throws {@link AddVariantError}. */
export function addVariantContext(root: string, req: AddVariantRequest, config: InspaConfig = loadConfig(root)): AddVariantContext {
  const problem = variantNameProblem(req.value);
  if (problem) throw new AddVariantError(problem, "invalid");
  const description = cleanDescription(req.description ?? "");
  if (!description) throw new AddVariantError("Describe how the new variant should look", "invalid");
  const d = componentDetail(root, req.component, config);
  if (!d) throw new AddVariantError(`No component ${req.component}`, "not-found");
  const full = resolveInsideRoot(root, d.file);
  // A `cva` part names its kinds in the call, not in a prop's type.
  const p =
    d.props.find((x) => x.name === req.prop && x.values?.length) ??
    cvaKinds(readFileSync(full, "utf8"), d.file).find((k) => k.prop === req.prop && k.of.toLowerCase().startsWith(d.name.toLowerCase()));
  const values = p?.values?.filter((v) => v !== "true" && v !== "false") ?? [];
  if (!p || !values.length) {
    throw new AddVariantError(`<${d.name}>'s ${req.prop} prop isn't a union of string values`, "no-prop");
  }
  if (values.includes(req.value)) throw new AddVariantError(`<${d.name}> already has ${req.prop}="${req.value}"`, "exists");
  const base = req.base ?? (p.default !== undefined && values.includes(p.default) ? p.default : values[0]!);
  if (!values.includes(base)) throw new AddVariantError(`<${d.name}> has no ${req.prop}="${base}" to start from`, "no-base");

  const abs = path.resolve(root);
  let stylesheets: string[] = [];
  try {
    stylesheets = cssImportsIn(readFileSync(full, "utf8"))
      .map((spec) => path.resolve(path.dirname(full), spec))
      .filter((f) => f.startsWith(abs + path.sep))
      .map((f) => toPosix(path.relative(abs, f)));
  } catch {
    /* the catalog just read it; a race only loses the stylesheet hint */
  }
  const tokens = discoverTokens(root, config)
    .tokens.slice(0, MAX_VARIANT_TOKENS)
    .map((t) => ({ name: t.name, value: t.value }));
  return {
    component: d.name,
    file: d.file,
    line: d.line,
    src: `${d.file}:${d.line}:1`,
    prop: req.prop,
    values,
    value: req.value,
    base,
    description,
    stylesheets,
    tokens,
  };
}

/** The agent prompt for one Add variant edit. Its `- add-variant …` lines are what {@link parseAddVariant} reads. */
export function addVariantPrompt(ctx: AddVariantContext): string {
  const files = [ctx.file, ...ctx.stylesheets];
  const lines = [
    `Add a new variant to the <${ctx.component}> component: ${ctx.prop}="${ctx.value}".`,
    `Start from its existing ${ctx.prop}="${ctx.base}" variant and change it to look: ${ctx.description}`,
    `Add "${ctx.value}" to the ${ctx.prop} prop's values, and give it its own styles next to the other values' (same pattern, e.g. the way "${ctx.base}" is styled).`,
    `Edit only ${files.join(" and ")}. Don't change the existing variants or any call site. Use the design tokens below as var(--name); no raw colours or sizes.`,
    "",
    `- add-variant component: ${ctx.component}`,
    `- add-variant file: ${ctx.file}`,
    `- add-variant prop: ${ctx.prop}`,
    `- add-variant values: ${ctx.values.join(", ")}`,
    `- add-variant value: ${ctx.value}`,
    `- add-variant from: ${ctx.base}`,
    ...ctx.stylesheets.map((s) => `- add-variant stylesheet: ${s}`),
  ];
  if (ctx.tokens.length) {
    lines.push("", "Tokens available:", ...ctx.tokens.map((t) => `  ${t.name}: ${t.value}`));
  }
  return lines.join("\n");
}

/** The structured part of an Add variant prompt, or null when `prompt` isn't one. */
export interface ParsedAddVariant {
  component: string;
  file: string;
  prop: string;
  value: string;
  base: string;
  stylesheets: string[];
}

export function parseAddVariant(prompt: string): ParsedAddVariant | null {
  const got: Record<string, string> = {};
  const stylesheets: string[] = [];
  for (const raw of prompt.split(/\r?\n/)) {
    const m = /^- add-variant ([a-z]+): (.+)$/.exec(raw.trim());
    if (!m) continue;
    if (m[1] === "stylesheet") stylesheets.push(m[2]!.trim());
    else got[m[1]!] = m[2]!.trim();
  }
  const { component, file, prop, value, from } = got;
  if (!component || !file || !prop || !value || !from) return null;
  return { component, file, prop, value, base: from, stylesheets };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UNION = String.raw`(?:"[^"\n]*"|'[^'\n]*')(?:\s*\|\s*(?:"[^"\n]*"|'[^'\n]*'))*`;

/**
 * Add `"value"` to the literal union of `prop` in a component's source: the prop's own
 * annotation (`variant?: "primary" | "secondary"`), else the local type alias it names
 * (`variant: Tone` with `type Tone = "a" | "b"`). Returns null when there is no such union.
 */
export function addUnionMember(source: string, prop: string, value: string): string | null {
  const own = new RegExp(String.raw`(\b${esc(prop)}\??\s*:\s*)(${UNION})`).exec(source);
  let at: { index: number; text: string } | null = own ? { index: own.index + own[1]!.length, text: own[2]! } : null;
  if (!at) {
    const named = new RegExp(String.raw`\b${esc(prop)}\??\s*:\s*([A-Z][\w$]*)\b`).exec(source);
    const alias = named && new RegExp(String.raw`(\btype\s+${esc(named[1]!)}\s*=\s*\|?\s*)(${UNION})`).exec(source);
    if (alias) at = { index: alias.index + alias[1]!.length, text: alias[2]! };
  }
  if (!at) return null;
  const quote = at.text.startsWith("'") ? "'" : '"';
  const end = at.index + at.text.length;
  return `${source.slice(0, end)} | ${quote}${value}${quote}${source.slice(end)}`;
}

/**
 * The FakeAgent's style block: a copy of every rule whose selector names the base variant
 * (`.btn--secondary`, `.btn--secondary:hover`) with the new value in its place, appended
 * under a comment. Null when no rule names the base variant.
 */
export function copyVariantRules(css: string, base: string, value: string): string | null {
  const word = new RegExp(String.raw`(?<=[-_.])${esc(base)}(?![\w-])`, "g");
  const copies: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!sel || sel.startsWith("@")) continue;
    word.lastIndex = 0;
    if (!word.test(sel)) continue;
    copies.push(`${sel.replace(word, value)} {${m[2]}}`);
  }
  if (!copies.length) return null;
  return `${css.replace(/\s*$/, "")}\n\n/* ${value}: added by Add variant, from ${base} */\n${copies.join("\n\n")}\n`;
}

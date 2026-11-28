/** A design token as served by `GET /api/tokens` (same list the agent gets). */
export interface Token {
  name: string;
  value: string;
  file: string;
  /** Per-theme values (#747), e.g. `{ dark: "#17191e" }`; absent when no theme overrides the token. */
  themes?: Record<string, string>;
}

export type TokenKind = "color" | "spacing" | "radius" | "other";

export const KIND_LABELS: Record<TokenKind, string> = {
  color: "Color",
  spacing: "Spacing",
  radius: "Radius",
  other: "Other",
};

const KIND_ORDER: TokenKind[] = ["color", "spacing", "radius", "other"];

const COLOR_VALUE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(.*\))$/i;

/** Guess a token's kind from its name first, then its value. */
export function tokenKind(t: Pick<Token, "name" | "value">): TokenKind {
  const name = t.name.toLowerCase();
  const value = t.value.trim();
  if (/radius|rounded|corner/.test(name)) return "radius";
  if (/(^|[-_.])(space|spacing|gap|gutter|inset|pad|padding|margin)([-_.]|$)/.test(name)) return "spacing";
  if (COLOR_VALUE.test(value)) return "color";
  if (/(^|[-_.])(color|colour|bg|background|fg|border-color)([-_.]|$)/.test(name) && !/^var\(/.test(value)) return "color";
  return "other";
}

/** Group tokens by kind, in a stable order (color, spacing, radius, other), skipping empty groups. */
export function groupTokens(tokens: Token[]): Array<{ kind: TokenKind; tokens: Token[] }> {
  const groups = new Map<TokenKind, Token[]>(KIND_ORDER.map((k) => [k, []]));
  for (const t of tokens) groups.get(tokenKind(t))!.push(t);
  return KIND_ORDER.map((kind) => ({ kind, tokens: groups.get(kind)! })).filter((g) => g.tokens.length > 0);
}

/** The `file` of Tailwind theme tokens in `GET /api/tokens` (#732). */
export const TAILWIND_TOKEN_FILE = "tailwind";

/**
 * Tailwind's theme scale (#732) isn't all CSS variables on the page (spacing steps never are,
 * colours only once used), so its tokens are referenced with their value as the fallback:
 * `var(--spacing-6, 24px)` previews right either way. Filled by `getTokens`.
 */
const fallbacks = new Map<string, string>();

/** Remember the Tailwind tokens' values for {@link tokenReference} (#732). */
export function registerTokenFallbacks(tokens: readonly Token[]): void {
  fallbacks.clear();
  for (const t of tokens) if (t.file === TAILWIND_TOKEN_FILE) fallbacks.set(t.name, t.value);
}

/** What clicking a token inserts into the prompt: `var(--name)` for CSS custom properties, else the name. */
export function tokenReference(name: string): string {
  if (!name.startsWith("--")) return name;
  const fb = fallbacks.get(name);
  return fb ? `var(${name}, ${fb})` : `var(${name})`;
}

/** Insert `text` into `prompt` at `[start, end)` (or at the end), padding with spaces. Returns the new prompt and caret. */
export function insertAt(prompt: string, text: string, start = prompt.length, end = start): { value: string; caret: number } {
  const before = prompt.slice(0, start);
  const after = prompt.slice(end);
  const pre = before && !/\s$/.test(before) ? " " : "";
  const post = after && !/^\s/.test(after) ? " " : "";
  const value = before + pre + text + post + after;
  return { value, caret: (before + pre + text).length };
}

/**
 * Themes (#289): the tokens with their values in the forced theme (`properties`
 * as the overlay read them), so a dark-mode color matches its dark token.
 * Tokens the theme doesn't set keep their file value.
 */
export function themedTokens(tokens: Token[], properties: Readonly<Record<string, string>>): Token[] {
  return tokens.map((t) => {
    const v = properties[t.name];
    return typeof v === "string" && v.trim() && v.trim() !== t.value ? { ...t, value: v.trim() } : t;
  });
}

/** New token (#494): the core placement kind for a Tokens tab group (`other` has none). */
export function placementKind(kind: TokenKind): string | undefined {
  return kind === "other" ? undefined : kind;
}

const DEFAULT_PREFIX: Record<TokenKind, string> = { color: "--color-", spacing: "--space-", radius: "--radius-", other: "--" };

/**
 * The naming a group's tokens share: `--space-` when every `--` token in it starts with
 * `--space-`, else null (no rule). `other` never has one: it's a catch-all.
 */
export function groupPrefix(kind: TokenKind, tokens: Pick<Token, "name">[]): string | null {
  if (kind === "other") return null;
  const names = tokens.map((t) => t.name).filter((n) => n.startsWith("--"));
  if (!names.length) return null;
  const first = /^--[A-Za-z0-9_]+-/.exec(names[0]!)?.[0];
  return first && names.every((n) => n.startsWith(first)) ? first : null;
}

/** What a new token's name field starts with in a group: its shared prefix, else the kind's usual one. */
export function newTokenStart(kind: TokenKind, tokens: Pick<Token, "name">[]): string {
  return groupPrefix(kind, tokens) ?? DEFAULT_PREFIX[kind];
}

/**
 * Why `name` can't be a new token in the `kind` group, or null when it can (#494): a CSS custom
 * property (same rule as core `tokenNameProblem`), not already defined, following the group's
 * naming (`--space-*`), and (with a value) one the Tokens tab would list under this group.
 */
export function newTokenNameProblem(name: string, value: string, kind: TokenKind, all: Token[]): string | null {
  if (!name.startsWith("--")) return "A token name starts with -- (e.g. --color-brand-2)";
  if (!/^--[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name)) return "Use letters, digits, - and _ after the -- (up to 64 characters)";
  if (all.some((t) => t.name === name)) return `${name} already exists`;
  const group = all.filter((t) => tokenKind(t) === kind);
  const prefix = groupPrefix(kind, group);
  if (prefix && (!name.startsWith(prefix) || name.length === prefix.length)) {
    return `${KIND_LABELS[kind]} tokens here are named ${prefix}… (e.g. ${prefix}${kind === "color" ? "brand-2" : "3"})`;
  }
  if (value.trim() && tokenKind({ name, value: value.trim() }) !== kind) {
    const other = tokenKind({ name, value: value.trim() });
    return kind === "color"
      ? "That value isn't a colour (use #hex, rgb(), hsl() or oklch())"
      : `That would be listed under ${KIND_LABELS[other]}: name it like a ${KIND_LABELS[kind].toLowerCase()} token (e.g. ${DEFAULT_PREFIX[kind]}…)`;
  }
  return null;
}

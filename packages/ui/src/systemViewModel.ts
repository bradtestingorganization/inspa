/**
 * The System view (SystemView.tsx): one view of the design system, shared by the canvas home's left bar and the
 * editor's left panel. What it groups and how it searches lives here. Pure: no React, no DOM.
 *
 * Tokens are grouped by what they look like, not only by `tokenKind` (which has no Type): colours, type (font size,
 * weight, family, line height), spacing, radius, shadow, and the rest.
 */
import { type CatalogComponent, filterComponents, groupByFolder } from "./components.js";
import { previewKind, resolveTokenValue } from "./tokenPreviewModel.js";
import { type Token, type TokenKind, tokenKind } from "./tokens.js";
import type { TokenRef } from "./tokenUsage.js";

export type TokenSection = "color" | "type" | "spacing" | "radius" | "shadow" | "other";

export const SECTION_LABELS: Record<TokenSection, string> = {
  color: "Colour",
  type: "Type",
  spacing: "Spacing",
  radius: "Radius",
  shadow: "Shadow",
  other: "Other",
};

const SECTION_ORDER: TokenSection[] = ["color", "type", "spacing", "radius", "shadow", "other"];

const TYPE_NAME = /font|text-|type-|leading|line-height|tracking|letter-spacing|(^|[-_.])(fs|fw|lh)([-_.]|$)/;

/** Which System section a token is listed under. */
export function tokenSection(t: Token, all: readonly Token[]): TokenSection {
  const kind = tokenKind(t);
  if (kind === "color") return "color";
  if (kind === "radius") return "radius";
  const p = previewKind(t, resolveTokenValue(t.value, all));
  if (p === "color") return "color";
  if (p === "font-size" || p === "font-weight" || p === "font-family") return "type";
  if (p === "shadow") return "shadow";
  if (p === "radius") return "radius";
  // A line height or letter spacing is a length, but it is part of the type scale.
  if (TYPE_NAME.test(t.name.toLowerCase()) && kind !== "spacing") return "type";
  if (p === "spacing" || kind === "spacing") return "spacing";
  return "other";
}

/** The `tokenKind` group a new token in this section is added to (#494); Type and Shadow go with Other. */
export function sectionTokenKind(s: TokenSection): TokenKind {
  return s === "color" || s === "spacing" || s === "radius" ? s : "other";
}

/** Tokens by section, in a stable order, empty sections left out. */
export function groupSystemTokens(tokens: readonly Token[]): Array<{ section: TokenSection; tokens: Token[] }> {
  const by = new Map<TokenSection, Token[]>(SECTION_ORDER.map((s) => [s, []]));
  for (const t of tokens) by.get(tokenSection(t, tokens))!.push(t);
  return SECTION_ORDER.map((section) => ({ section, tokens: by.get(section)! })).filter((g) => g.tokens.length > 0);
}

/** Case-insensitive match on a token's name (with or without `--`) or value. */
export function filterTokens(tokens: readonly Token[], query: string): Token[] {
  const q = query.trim().toLowerCase().replace(/^--/, "");
  if (!q) return [...tokens];
  return tokens.filter((t) => t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q));
}

/** The view's searchable contents: token sections and component folders that match `query`. */
export function systemContents(
  tokens: readonly Token[],
  components: readonly CatalogComponent[],
  query: string,
): {
  tokens: Array<{ section: TokenSection; tokens: Token[] }>;
  folders: Array<{ folder: string; shared: boolean; components: CatalogComponent[] }>;
  matches: number;
} {
  const shown = filterTokens(tokens, query);
  // Sections are judged on every token (a var() alias resolves through the whole list), then filtered.
  const keep = new Set(shown);
  const groups = groupSystemTokens(tokens)
    .map((g) => ({ section: g.section, tokens: g.tokens.filter((t) => keep.has(t)) }))
    .filter((g) => g.tokens.length > 0);
  const folders = groupByFolder(filterComponents([...components], query));
  return { tokens: groups, folders, matches: shown.length + folders.reduce((n, f) => n + f.components.length, 0) };
}

/** Any token with a value per theme (#747): the colour grid then shows light and dark. */
export const hasModes = (tokens: readonly Token[]): boolean => tokens.some((t) => !!t.themes && Object.keys(t.themes).length > 0);

/** The dark value of a token, when a theme named like dark overrides it. */
export function darkValue(t: Token): string | null {
  if (!t.themes) return null;
  const key = Object.keys(t.themes).find((k) => /dark/i.test(k)) ?? Object.keys(t.themes)[0];
  return key ? (t.themes[key] ?? null) : null;
}

/** What a colour swatch paints: the value, or light and dark split on the diagonal when the token has a dark value. */
export function swatchBackground(t: Token, all: readonly Token[]): string {
  const light = resolveTokenValue(t.value, all) ?? t.value;
  const dark = darkValue(t);
  if (!dark) return light;
  const d = resolveTokenValue(dark, all) ?? dark;
  return `linear-gradient(135deg, ${light} 50%, ${d} 50%)`;
}

/** A swatch's tooltip: `--color-accent: #2b59ff`, plus `· dark #7c9bff` when it has one. */
export function swatchTitle(t: Token): string {
  const dark = darkValue(t);
  return `${t.name}: ${t.value}${dark ? ` · dark ${dark}` : ""}`;
}

/** How many source lines use a token (its definition left out). */
export const refUses = (refs: readonly TokenRef[]): number => refs.filter((r) => !r.definition).length;

/** `1 use`, `12 uses`, with `+` when the server stopped at its cap. */
export const usesLabel = (n: number, truncated = false): string => `${n}${truncated ? "+" : ""} use${n === 1 && !truncated ? "" : "s"}`;

/** The overview's design-system health: `36 off-system`, `On system`, or null while nothing has been checked. */
export function healthText(off: number | null): string | null {
  if (off === null) return null;
  return off ? `${off} off-system` : "On system";
}

/** The overview line: `24 components · 41 tokens` (a part left out when there are none). */
export function overviewText(components: number | null, tokens: number | null): string {
  const parts: string[] = [];
  if (components) parts.push(`${components} component${components === 1 ? "" : "s"}`);
  if (tokens) parts.push(`${tokens} token${tokens === 1 ? "" : "s"}`);
  return parts.join(" · ") || "No components or tokens yet";
}

/** Section keys: what the view keeps open or shut. */
export const tokenKey = (s: TokenSection) => `tokens:${s}`;
export const folderKey = (folder: string) => `components:${folder}`;

/** `src/components/Button.tsx` → `Button.tsx`. */
export const fileName = (path: string): string => path.split("/").pop() ?? path;

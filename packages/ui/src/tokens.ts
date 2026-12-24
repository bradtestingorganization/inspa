/** A design token as served by `GET /api/tokens` (same list the agent gets). */
export interface Token {
  name: string;
  value: string;
  file: string;
  /** Per-theme values (#747), e.g. `{ dark: "#17191e" }`; absent when no theme overrides the token. */
  themes?: Record<string, string>;
}

export type TokenKind = "color" | "spacing" | "radius" | "other";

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

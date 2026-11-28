/**
 * Tokens tab "Where used" (#356): what the UI asks the overlay for one token, and how
 * the answer and the server's file references read in the Tokens panel.
 */
import {
  PROTOCOL_VERSION,
  TOKEN_USAGE_PROPERTIES,
  type TokenUsageMessage,
  type TokenUsageResultMessage,
} from "./protocol.js";
import { type Token, tokenKind } from "./tokens.js";

/** One source line that references a token (`GET /api/tokens/usage`). */
export interface TokenRef {
  file: string;
  line: number;
  text: string;
  definition?: boolean;
}

/** What the Tokens panel shows for the token being looked up. */
export interface TokenUsage {
  name: string;
  count: number;
  srcs: string[];
  properties: string[];
}

const COLOR = ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "fill", "stroke"];
const SPACING = ["padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom", "margin-left", "row-gap", "column-gap"];
const RADIUS = ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"];

/**
 * The CSS properties worth comparing for a token, from its kind (color, spacing,
 * radius) or, for the rest, its name (`--font-size-*`, `--shadow-*`, …).
 */
export function usageProperties(t: Pick<Token, "name" | "value">): string[] {
  const kind = tokenKind(t);
  if (kind === "color") return COLOR;
  if (kind === "spacing") return SPACING;
  if (kind === "radius") return RADIUS;
  const n = t.name.toLowerCase();
  if (/shadow|elevation/.test(n)) return ["box-shadow"];
  if (/weight/.test(n)) return ["font-weight"];
  if (/leading|line-height/.test(n)) return ["line-height"];
  if (/tracking|letter-spacing/.test(n)) return ["letter-spacing"];
  if (/size|text-|type-/.test(n)) return ["font-size"];
  if (/font|family/.test(n)) return ["font-family"];
  // Unknown: every property the overlay knows (it skips the ones the value isn't valid for).
  return [...TOKEN_USAGE_PROPERTIES];
}

/** The overlay request for a token: outline its uses, and with `select`, select them all. */
export function tokenUsageMessage(t: Pick<Token, "name" | "value">, select = false): TokenUsageMessage {
  return {
    type: "inspa:token-usage",
    version: PROTOCOL_VERSION,
    name: t.name,
    value: t.value,
    properties: usageProperties(t),
    ...(select ? { select: true } : {}),
  };
}

/** Removes the overlay's outlines. */
export const CLEAR_TOKEN_USAGE: TokenUsageMessage = { type: "inspa:token-usage", version: PROTOCOL_VERSION, name: null };

/** The panel's state from the overlay's answer (bad fields dropped). */
export function usageFromMessage(msg: TokenUsageResultMessage): TokenUsage | null {
  if (typeof msg.name !== "string" || !msg.name) return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { name: msg.name, count: Math.max(0, Number(msg.count) || 0), srcs: strings(msg.srcs), properties: strings(msg.properties) };
}

/** `12 on this page`, `1 on this page`, `Not used on this page`. */
export function usageCountLabel(count: number): string {
  return count > 0 ? `${count} on this page` : "Not used on this page";
}

/** `as background-color, color`: the properties the matches use the token for. */
export function usagePropertiesLabel(properties: readonly string[]): string {
  return properties.length ? `as ${properties.join(", ")}` : "";
}

/** `src/components/Button.css:15`: what clicking a reference copies. */
export function refLocation(r: Pick<TokenRef, "file" | "line">): string {
  return `${r.file}:${r.line}`;
}

/** `GET /api/tokens/usage` body → references (bad rows dropped). */
export function parseTokenRefs(body: unknown): { refs: TokenRef[]; truncated: boolean } {
  const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const refs = (Array.isArray(o.refs) ? o.refs : [])
    .filter(
      (r): r is TokenRef =>
        !!r && typeof r === "object" && typeof (r as TokenRef).file === "string" && Number.isFinite((r as TokenRef).line),
    )
    .map((r) => ({
      file: r.file,
      line: Number(r.line),
      text: typeof r.text === "string" ? r.text : "",
      ...(r.definition === true ? { definition: true } : {}),
    }));
  return { refs, truncated: o.truncated === true };
}

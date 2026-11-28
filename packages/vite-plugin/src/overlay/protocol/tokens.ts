/** Inspa overlay protocol: token usage, token preview and selection colours. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/**
 * Tokens tab "Where used" (#356): CSS properties the overlay may compare against a
 * token's resolved value. The UI picks the ones that fit the token's kind.
 */
export const TOKEN_USAGE_PROPERTIES = [
  "color",
  "background-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "letter-spacing",
  "box-shadow",
] as const;
export type TokenUsageProperty = (typeof TOKEN_USAGE_PROPERTIES)[number];

/** Most elements outlined / reported by one `inspa:token-usage` (#356). */
export const MAX_TOKEN_USAGE = 200;

/**
 * UI → app (#356): outline every element on the page whose computed style resolves to
 * the token `name` (`var(name)`, or `value` when the page doesn't define it) in any of
 * `properties`. `select: true` also turns the matches into one multi-selection (the
 * same `inspa:select` path as Find instances). `name: null` removes the outlines.
 * The overlay answers `inspa:token-usage-result`.
 */
export interface TokenUsageMessage {
  type: "inspa:token-usage";
  version: typeof PROTOCOL_VERSION;
  name: string | null;
  value?: string;
  properties?: string[];
  select?: boolean;
}

/** App → UI (#356): how many elements on this page use the token, and where they come from. */
export interface TokenUsageResultMessage {
  type: "inspa:token-usage-result";
  version: typeof PROTOCOL_VERSION;
  name: string;
  count: number;
  /** `data-inspa-src` of the matches, document order (at most `MAX_TOKEN_USAGE`). */
  srcs: string[];
  /** The CSS properties that matched, across all elements. */
  properties: string[];
}

/**
 * UI → app (#423): preview a token value live by setting the custom property `name` on the
 * page's `:root` (inline style), no file write. `value: null` restores what `:root` had.
 */
export interface TokenPreviewMessage {
  type: "inspa:token-preview";
  version: typeof PROTOCOL_VERSION;
  name: string;
  value: string | null;
}

/** One style rule colouring the selection (#515): its file (root-relative), selector, and reach. */
export interface SelectionColourRule {
  file: string;
  /** The selector as the browser serialises it. */
  selector: string;
  /** Elements inside the selection (the element and its descendants) it styles. */
  inside: number;
  /** Elements outside the selection it also styles. */
  outside: number;
}

/** One colour used inside the selection (#515). */
export interface SelectionColour {
  /** A token (`--color-ink-muted`) or a raw literal as the browser serialises it (`rgb(91, 96, 112)`). */
  colour: string;
  kind: "token" | "raw";
  /** What it renders as now (for the swatch). */
  value: string;
  /** Elements inside the selection whose rules use it. */
  count: number;
  rules: SelectionColourRule[];
}

/**
 * UI → app (#515): `scan: true` asks for the colours of the selected element's subtree
 * (answered with `inspa:selection-colours-result`); `preview: { from, to }` previews
 * `from` → `var(to)` inside the selection only (no file write); `preview: null` drops it.
 */
export interface SelectionColoursMessage {
  type: "inspa:selection-colours";
  version: typeof PROTOCOL_VERSION;
  scan?: boolean;
  preview?: { from: string; to: string } | null;
}

/** App → UI (#515): the colours used inside the selection (`src` = the selected element's stamp, none when nothing is selected). */
export interface SelectionColoursResultMessage {
  type: "inspa:selection-colours-result";
  version: typeof PROTOCOL_VERSION;
  src?: string;
  colours: SelectionColour[];
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type TokensToUiMessage = TokenUsageResultMessage | SelectionColoursResultMessage;
export type TokensToOverlayMessage = TokenUsageMessage | TokenPreviewMessage | SelectionColoursMessage;

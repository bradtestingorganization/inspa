/**
 * Accessibility section logic (#281): turns the overlay's `A11yFacts` for the
 * selection into what the Inspector shows (contrast ratio, AA/AAA, the colours'
 * token names, passing token suggestions) and the edit-result guardrail
 * (a contrast regression after an edit). The math is `@inspa/core/contrast`.
 *
 * Pure: no React, no DOM.
 */
import {
  checkContrast,
  contrastRegression,
  passingTokens,
  tokensForColor,
  type ContrastInput,
  type ContrastRegression,
  type ContrastResult,
  type ContrastSuggestion,
} from "@inspa/core/contrast";
import type { A11yFacts } from "./protocol.js";
import type { Token } from "./tokens.js";

export interface A11ySummary {
  contrast?: ContrastResult;
  /** Token names of the text colour / the background behind it (empty when off-system). */
  colorTokens: string[];
  backgroundTokens: string[];
  /** When contrast fails AA: text colours and backgrounds that would pass, nearest first. */
  suggestColor: ContrastSuggestion[];
  suggestBackground: ContrastSuggestion[];
}

/** The contrast part of the facts. */
export function contrastInput(f: A11yFacts): ContrastInput {
  return { color: f.color, backgrounds: f.backgrounds, fontSize: f.fontSize, fontWeight: f.fontWeight };
}

/** Is this a usable `A11yFacts` from the overlay (a message from another frame could be anything)? */
export function isA11yFacts(x: unknown): x is A11yFacts {
  if (!x || typeof x !== "object") return false;
  const f = x as Record<string, unknown>;
  return (
    typeof f["color"] === "string" &&
    Array.isArray(f["backgrounds"]) &&
    (f["backgrounds"] as unknown[]).every((b) => typeof b === "string") &&
    typeof f["role"] === "string" &&
    typeof f["name"] === "string"
  );
}

export function summarize(facts: A11yFacts, tokens: readonly Token[]): A11ySummary {
  const input = contrastInput(facts);
  const contrast = checkContrast(input);
  const colorTokens = tokensForColor(facts.color, tokens);
  // The background as painted (alpha resolved against the parents) is what a token must equal.
  const backgroundTokens = contrast ? tokensForColor(contrast.background, tokens) : [];
  const failing = !!contrast && !contrast.aa;
  return {
    ...(contrast ? { contrast } : {}),
    colorTokens,
    backgroundTokens,
    suggestColor: failing ? passingTokens({ change: "color", input, tokens }) : [],
    suggestBackground: failing ? passingTokens({ change: "background-color", input, tokens }) : [],
  };
}

/** The contrast regression an edit caused on the edited element, or null. */
export function regression(before: A11yFacts | undefined, after: A11yFacts | undefined): ContrastRegression | null {
  if (!before || !after) return null;
  return contrastRegression(contrastInput(before), contrastInput(after));
}

/** `Missing label` / `Pay now (from contents)` for the name row. */
export function nameText(f: A11yFacts): string {
  if (f.missingLabel) return "Missing label";
  if (!f.name) return "—";
  return f.name;
}

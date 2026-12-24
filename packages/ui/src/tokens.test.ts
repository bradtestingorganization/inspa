import { describe, expect, it } from "vitest";
import { tokenKind } from "./tokens.js";

describe("tokenKind", () => {
  it.each([
    ["--color-accent", "#2b59ff", "color"],
    ["--brand", "rgb(0 0 0 / 50%)", "color"],
    ["--surface", "oklch(70% 0.1 200)", "color"],
    ["--color-ink", "black", "color"],
    ["--space-2", "8px", "spacing"],
    ["--gap-lg", "24px", "spacing"],
    ["--radius-md", "8px", "radius"],
    ["--rounded-full", "9999px", "radius"],
    ["--font-mono", "Menlo, monospace", "other"],
    ["--shadow-1", "0 1px 2px #0002", "other"],
    ["--color-link", "var(--color-accent)", "other"],
  ])("%s: %s → %s", (name, value, kind) => {
    expect(tokenKind({ name, value })).toBe(kind);
  });
});

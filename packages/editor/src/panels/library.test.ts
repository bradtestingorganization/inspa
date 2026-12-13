import { describe, expect, it } from "vitest";
import type { LibToken } from "./commands.js";
import { groupTokens, swatches, tokenKind } from "./library.js";

// The tokens-cssvars fixture's tokens (e2e/fixtures/tokens-cssvars/src/tokens.css), as the model sends them.
const tok = (name: string, value: string, dark?: string): LibToken => ({ name, value, file: "src/tokens.css", ...(dark ? { themes: { dark } } : {}) });
const ALL: LibToken[] = [
  tok("--color-brand-600", "#2f4ac0", "#91a7ff"),
  tok("--color-neutral-0", "#ffffff", "#141517"),
  tok("--color-accent", "var(--color-brand-600)"),
  tok("--button-bg", "var(--color-accent)"),
  tok("--space-gutter", "1.5rem"),
  tok("--space-alias", "var(--color-brand-600)"),
  tok("--font-display", '"Instrument Sans", system-ui, sans-serif'),
  tok("--loop-a", "var(--loop-b)"),
  tok("--loop-b", "var(--loop-a)"),
  tok("--color-fallback", "var(--missing, #fff)"),
];
const by = (name: string) => ALL.find((t) => t.name === name)!;

describe("tokenKind through aliases", () => {
  it.each([
    ["--color-accent", "color"],
    ["--button-bg", "color"],
    ["--color-fallback", "color"],
    ["--space-alias", "spacing"],
    ["--loop-a", "other"],
    ["--font-display", "other"],
  ])("%s is %s when the whole list is given", (name, kind) => {
    expect(tokenKind(by(name), ALL)).toBe(kind);
  });

  it("keeps an alias as other without the list (the classic behaviour)", () => {
    expect(tokenKind(by("--color-accent"))).toBe("other");
    expect(tokenKind(by("--button-bg"))).toBe("other");
  });
});

describe("groupTokens", () => {
  it("puts alias-only colour tokens under Colour", () => {
    const colour = groupTokens(ALL)
      .find((g) => g.kind === "color")!
      .tokens.map((t) => t.name);
    expect(colour).toEqual(expect.arrayContaining(["--color-accent", "--button-bg"]));
  });

  it("reads a filtered list's aliases through the whole list", () => {
    const shown = [by("--color-accent")];
    expect(groupTokens(shown)[0]!.kind).toBe("other");
    expect(groupTokens(shown, ALL)[0]!.kind).toBe("color");
  });
});

describe("swatches per mode", () => {
  it("resolves an alias's dark colour through the dark values", () => {
    expect(swatches(by("--color-accent"), ALL)).toEqual({ light: "#2f4ac0", dark: "#91a7ff" });
    expect(swatches(by("--button-bg"), ALL)).toEqual({ light: "#2f4ac0", dark: "#91a7ff" });
  });

  it("keeps a token's own dark value, and light when it has none", () => {
    expect(swatches(by("--color-neutral-0"), ALL)).toEqual({ light: "#ffffff", dark: "#141517" });
    expect(swatches(tok("--x", "#123456"), ALL)).toEqual({ light: "#123456", dark: "#123456" });
  });
});

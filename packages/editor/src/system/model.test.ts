import { describe, expect, it } from "vitest";
import { aliasOf, contrast, editTarget, expand, libraryStyles, newTokenName, pxOf, textName, words } from "./model.js";

describe("aliasOf and newTokenName (TK-2 add and alias)", () => {
  it("reads the token a bare var() points at", () => {
    expect(aliasOf("var(--color-brand-600)")).toBe("--color-brand-600");
    expect(aliasOf(" var( --x ) ")).toBe("--x");
    expect(aliasOf("var(--a, #fff)")).toBeNull();
    expect(aliasOf("#fff")).toBeNull();
  });
  it("makes a custom property from what was typed", () => {
    expect(newTokenName("brand-700")).toBe("--brand-700");
    expect(newTokenName("--color-brand-700")).toBe("--color-brand-700");
    expect(newTokenName("7up")).toBeNull();
    expect(newTokenName("a b")).toBeNull();
    expect(newTokenName("")).toBeNull();
  });
});

describe("editTarget (TK-2 line 7, 'Edits go to <file>' from TK-4's model)", () => {
  const json = { file: "tokens/tokens.json", mode: "dark", editable: true as const };
  const built = { file: "src/tokens.css", mode: "dark", generatedFrom: "tokens/tokens.json", editable: true as const };
  const refused = {
    file: "src/tokens.css",
    mode: "base",
    editable: { reason: "src/tokens.css is generated (header) and no tokens source defines --shadow-card" },
  };

  it("sends an edit of a built definition to its source", () => {
    expect(editTarget([built, json], "dark")).toEqual({ file: "tokens/tokens.json", generated: "src/tokens.css" });
  });
  it("uses the editable definition's own file for a hand-written token", () => {
    expect(editTarget([{ file: "src/tokens.css", mode: "base", editable: true }], "base")).toEqual({ file: "src/tokens.css" });
  });
  it("says why a token only a built file declares is refused", () => {
    expect(editTarget([refused], "base")).toEqual({ refused: refused.editable.reason });
  });
  it("writes a mode with no definition of its own next to the base one", () => {
    expect(editTarget([{ ...json, mode: "base" }], "dark")).toEqual({ file: "tokens/tokens.json" });
  });
  it("is null when the model has nothing for the token", () => {
    expect(editTarget(undefined, "base")).toBeNull();
    expect(editTarget([], "base")).toBeNull();
  });
});

describe("what the library lists", () => {
  const t = (name: string, value: string, file = "src/theme.css") => ({ name, value, file });

  it("writes values out and adds lengths up", () => {
    const all = [t("--radius", "0.625rem"), t("--loop", "var(--loop)")];
    expect(expand("calc(var(--radius) - 4px)", all)).toBe("calc(0.625rem - 4px)");
    expect(pxOf("calc(0.625rem - 4px)")).toBe(6);
    expect(expand("var(--loop)", all)).toBeNull();
    expect(pxOf("50%")).toBeNull();
  });

  it("shows a color written twice once, and the project's own spaces over Tailwind's", () => {
    const tokens = [
      t("--color-primary", "var(--primary)"),
      t("--primary", "oklch(0.2 0.04 265)"),
      t("--color-text-2", "#5d6470"),
      t("--space-gutter", "24px"),
      t("--spacing-4", "1rem", "tailwind"),
      t("--text-sm", "0.875rem", "tailwind"),
      t("--text-lg", "1.125rem", "tailwind"),
    ];
    const s = libraryStyles(tokens, { "--text-sm": 1 });
    expect(s.colors.map((c) => [c.label, c.token.name])).toEqual([
      ["primary", "--primary"],
      ["text-2", "--color-text-2"],
    ]);
    expect(s.spacing.map((x) => x.px)).toEqual([24]);
    expect(s.text.map((x) => x.label)).toEqual(["sm"]);
  });

  it("says names in words", () => {
    expect(words("iconSize")).toBe("Icon size");
    expect(words("ContentBlock2")).toBe("Content block 2");
    expect(textName("sm")).toBe("Small");
    expect(textName("2xl")).toBe("2x large");
  });

  it("measures contrast", () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21);
  });
});

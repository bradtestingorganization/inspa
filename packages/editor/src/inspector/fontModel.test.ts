import { describe, expect, it } from "vitest";
import { familyOf, fontFile, fontName, fontTokens, normStack } from "./fontModel.js";

describe("fonts in the Design tab", () => {
  it("names a stack by its first family", () => {
    expect(familyOf('"Playfair Display", Georgia, serif')).toBe("Playfair Display");
    expect(familyOf("__Playfair_Display_5cfdac, __Playfair_Display_Fallback_5cfdac")).toBe("Playfair Display");
    expect(familyOf("ui-sans-serif, system-ui")).toBe("System font");
    expect(familyOf("ui-serif, Georgia, serif")).toBe("System serif");
    expect(familyOf("ui-monospace, SFMono-Regular, monospace")).toBe("System mono");
    expect(familyOf("var(--font-geist)")).toBe("");
  });

  it("finds the project's fonts among its tokens", () => {
    const tokens = [
      { name: "--font-sans", value: '"Inter", sans-serif' },
      { name: "--font-heading", value: "var(--font-geist)" },
      { name: "--font-size-sm", value: "12px" },
      { name: "--font-weight-bold", value: "700" },
      { name: "--color-font", value: "#111" },
    ];
    expect(fontTokens(tokens).map((t) => [t.name, fontName(t)])).toEqual([
      ["--font-sans", "Inter"],
      ["--font-heading", "heading"],
    ]);
  });

  it("compares stacks however they are written", () => {
    expect(normStack("'Open Sans',serif")).toBe(normStack('"Open Sans", serif'));
  });

  it("names a font from its file", () => {
    expect(fontFile("BrandSans-Regular.woff2")).toEqual({ family: "Brand Sans", mediaType: "font/woff2" });
    expect(fontFile("Inter[wght].TTF")).toEqual({ family: "Inter", mediaType: "font/ttf" });
    expect(fontFile("notes.pdf")).toBeNull();
  });
});

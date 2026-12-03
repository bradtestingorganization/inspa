import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
const block = (src: string) => Object.fromEntries([...src.matchAll(/--(sketch-frame-[a-z]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
const [light, dark] = [css.slice(0, css.indexOf("@media (prefers-color-scheme: dark)")), css.slice(css.indexOf("@media (prefers-color-scheme: dark)"))].map(
  block,
);
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe("a drawn frame is the opposite of the editor (sketch frame tokens)", () => {
  it("has the three tokens in both themes, dark in light and light in dark", () => {
    expect(Object.keys(light!).sort()).toEqual(["sketch-frame-bg", "sketch-frame-ink", "sketch-frame-line"]);
    expect(Object.keys(dark!).sort()).toEqual(["sketch-frame-bg", "sketch-frame-ink", "sketch-frame-line"]);
    expect(lum(light!["sketch-frame-bg"]!)).toBeLessThan(0.2);
    expect(lum(dark!["sketch-frame-bg"]!)).toBeGreaterThan(0.6);
  });
  it("keeps its ink readable on its fill (AA, 4.5:1) in both themes", () => {
    expect(contrast(light!["sketch-frame-ink"]!, light!["sketch-frame-bg"]!)).toBeGreaterThan(4.5);
    expect(contrast(dark!["sketch-frame-ink"]!, dark!["sketch-frame-bg"]!)).toBeGreaterThan(4.5);
  });
});

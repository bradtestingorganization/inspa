import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { invoices } from "./data/invoices.js";
import { parseTokens } from "./parseTokens.js";
import tokensJson from "./tokens.json";

const srcDir = import.meta.dirname;
const tokensCss = readFileSync(join(srcDir, "tokens.css"), "utf8");

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return cssFiles(p);
    return p.endsWith(".css") && name !== "tokens.css" ? [p] : [];
  });
}

describe("tokens", () => {
  it("tokens.json is in sync with tokens.css (run `npm run tokens` to regenerate)", () => {
    expect(tokensJson).toEqual(parseTokens(tokensCss));
  });

  it("defines the brand palette, spacing, radii and fonts", () => {
    const t = parseTokens(tokensCss);
    expect(t["color-accent"]?.toLowerCase()).toBe("#2b59ff");
    expect(t["color-ink"]?.toLowerCase()).toBe("#0e0f12");
    expect(t["color-surface-muted"]?.toLowerCase()).toBe("#f4f5f7");
    expect(Object.keys(t).filter((k) => k.startsWith("space-")).length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(t).some((k) => k.startsWith("radius-"))).toBe(true);
    expect(t["font-sans"]).toMatch(/^"Geist",.*sans-serif$/);
    expect(t["font-mono"]).toMatch(/^"Geist Mono",.*monospace$/);
  });

  it("every var() used in app CSS is a defined token", () => {
    const defined = new Set(Object.keys(parseTokens(tokensCss)));
    for (const file of cssFiles(srcDir)) {
      for (const m of readFileSync(file, "utf8").matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        expect(defined.has(m[1]!), `${file}: --${m[1]} is not defined in tokens.css`).toBe(true);
      }
    }
  });

  it("component and page CSS uses no raw colors, fonts or spacing", () => {
    for (const file of cssFiles(srcDir)) {
      const css = readFileSync(file, "utf8");
      expect(css, file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      expect(css, file).not.toMatch(/font-family:(?!\s*var\()/);
      if (file.includes(join("src", "components")) || file.includes(join("src", "billing"))) {
        // Only hairline borders/outlines may use raw pixels.
        expect(css.replace(/\b[12]px\b/g, ""), file).not.toMatch(/\d+px/);
      }
    }
  });
});

describe("fixture data", () => {
  it("has 10+ invoices covering every status", () => {
    expect(invoices.length).toBeGreaterThanOrEqual(10);
    expect(new Set(invoices.map((i) => i.status))).toEqual(new Set(["Paid", "Pending", "Overdue"]));
    expect(new Set(invoices.map((i) => i.id)).size).toBe(invoices.length);
  });
});

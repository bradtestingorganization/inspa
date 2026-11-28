// Geist Pixel accents (#743): the pixel face is a token, bundled offline under SIL OFL, and used only for
// accents (keyboard hints, the logo wordmark, badges/counters, empty-state headings), never body text or inputs.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const css = (f: string) => readFileSync(join(here, f), "utf8");
const cssFiles = readdirSync(here).filter((f) => f.endsWith(".css"));

/** Every rule (selector list + body) whose body mentions `needle`, comments stripped. */
function rulesUsing(src: string, needle: string): { selectors: string[]; body: string }[] {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { selectors: string[]; body: string }[] = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, sel = "", body = ""] = m;
    if (!body.includes(needle)) continue;
    out.push({ selectors: sel.split(",").map((s) => s.trim()).filter(Boolean), body });
  }
  return out;
}

const ALLOWED = new Set(["kbd", ".ip-kbd", ".ip-logo", ".ip-cm-badge", ".ip-tokens-count", ".ip-audit-count", ".ip-empty > p:first-child"]);

describe("Geist Pixel accent font (#743)", () => {
  it("is a token in tokens.css, bundled from @fontsource/geist-pixel with a Geist Mono fallback", () => {
    const tokens = css("tokens.css");
    expect(tokens).toContain('@import "@fontsource/geist-pixel/index.css";');
    expect(tokens).toMatch(/--ip-font-pixel:\s*"Geist Pixel",\s*"Geist Mono Variable"/);
  });

  it("ships the font files and its SIL OFL 1.1 licence", () => {
    const require = createRequire(import.meta.url);
    const pkg = dirname(require.resolve("@fontsource/geist-pixel/package.json"));
    expect(readFileSync(join(pkg, "LICENSE"), "utf8")).toContain("SIL Open Font License, Version 1.1");
    expect(readFileSync(join(pkg, "index.css"), "utf8")).toContain("font-family: 'Geist Pixel'");
  });

  it("is used only on the accent selectors, never on body text or inputs", () => {
    const used: string[] = [];
    for (const f of cssFiles) {
      if (f === "tokens.css") continue;
      for (const r of rulesUsing(css(f), "var(--ip-font-pixel)")) {
        expect(r.body).toMatch(/font-family:\s*var\(--ip-font-pixel\)/);
        used.push(...r.selectors);
      }
    }
    expect(new Set(used)).toEqual(ALLOWED);
    for (const s of used) expect(s).not.toMatch(/\b(body|html|input|textarea|select)\b|insp-input/);
  });

  it("keyboard hints are no longer forced back to the mono face after the kit", () => {
    // Every stylesheet (found, not listed): the only face a rule may give .ip-kbd is the pixel one.
    const faces = cssFiles.flatMap((f) => rulesUsing(css(f), "font-family").filter((r) => r.selectors.includes(".ip-kbd")));
    expect(faces.length).toBeGreaterThan(0);
    for (const r of faces) expect(r.body).toMatch(/font-family:\s*var\(--ip-font-pixel\)/);
  });
});

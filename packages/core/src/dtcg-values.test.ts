/**
 * DTCG 2025.10 token values (#1694, TK-6): colour and dimension objects read into the same model
 * as the string form, written back in their own shape, `$type` inherited, `$ref` resolved.
 * The `dtcg2025` unit fixture mirrors the `tokens-json` e2e fixture (TK-fx); switch to the
 * platform's `tokens-dtcg2025` fixture (TK-fx2, #1691) when it lands.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseJsonTokens } from "./context.js";
import { cssToDtcgColor, cssToDtcgDimension, dtcgColorToCss, dtcgDimensionToCss } from "./dtcg-values.js";
import { renameToken } from "./edit/rename-token.js";
import { JsonTokenError, scanJsonTokens, setJsonTokenValue } from "./edit/token-json.js";
import { setTokenValue } from "./edit/token-value.js";
import { readTokenModel } from "./token-model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DTCG = path.join(HERE, "../test/fixtures/tokens-round-trip/dtcg2025");
const LEGACY = path.join(HERE, "../../../e2e/fixtures/tokens-json/tokens");
const read = (dir: string) => readFileSync(path.join(dir, "tokens.json"), "utf8");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function project(from: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-dtcg-"));
  dirs.push(dir);
  cpSync(path.join(from, "tokens.json"), path.join(dir, "tokens.json"));
  return dir;
}

/** Lines that differ between two texts of the same line count. */
function changedLines(a: string, b: string): Array<[string, string]> {
  const x = a.split("\n");
  const y = b.split("\n");
  expect(y.length).toBe(x.length);
  return x.flatMap((l, i) => (l === y[i] ? [] : [[l, y[i]!] as [string, string]]));
}

describe("DTCG 2025.10 values: reading", () => {
  it("the 2025.10 fixture reads into the same tokens as the string-form tokens-json fixture", () => {
    const legacy = parseJsonTokens(JSON.parse(read(LEGACY)));
    const dtcg = parseJsonTokens(JSON.parse(read(DTCG)));
    expect(legacy.length).toBeGreaterThan(8);
    expect(dtcg).toEqual(legacy);
  });

  it("the token model (values, aliases, resolved, modes) is the same shape as tokens-json's", () => {
    const shape = (root: string) =>
      readTokenModel(root).map((t) => ({ name: t.name, values: t.values, aliases: t.aliases, resolved: t.resolved, modes: t.definitions.map((d) => d.mode) }));
    const legacy = shape(project(LEGACY));
    expect(legacy.length).toBeGreaterThan(8);
    expect(shape(project(DTCG))).toEqual(legacy);
  });

  it("converts colour objects by colour space, preferring hex for sRGB", () => {
    expect(dtcgColorToCss({ colorSpace: "srgb", components: [1, 0, 0], hex: "#ff0000" })).toBe("#ff0000");
    expect(dtcgColorToCss({ colorSpace: "srgb", components: [1, 0, 0], alpha: 0.5, hex: "#ff0000" })).toBe("#ff000080");
    expect(dtcgColorToCss({ colorSpace: "srgb", components: [1, 0.5, 0] })).toBe("color(srgb 1 0.5 0)");
    expect(dtcgColorToCss({ colorSpace: "oklch", components: [0.62, 0.19, 262], alpha: 0.8 })).toBe("oklch(0.62 0.19 262 / 0.8)");
    expect(dtcgColorToCss({ colorSpace: "hsl", components: [220, 80, 50] })).toBe("hsl(220 80% 50%)");
    expect(dtcgColorToCss({ colorSpace: "display-p3", components: [1, "none", 0] })).toBe("color(display-p3 1 none 0)");
    expect(dtcgDimensionToCss({ value: 16, unit: "px" })).toBe("16px");
    expect(dtcgDimensionToCss({ value: 1.5, unit: "rem" })).toBe("1.5rem");
  });

  it("inherits $type from the nearest group and never guesses it from the value", () => {
    const json = {
      a: { $type: "color", b: { c: { $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000ff" } } } },
      untyped: { $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000ff" } },
      d: { $type: "dimension", e: { $type: "color", $value: { value: 4, unit: "px" } } },
    };
    expect(parseJsonTokens(json)).toEqual([{ name: "--a-b-c", value: "#0000ff" }]);
  });

  it("resolves a whole-token $ref to an alias, and a property-level $ref to its value", () => {
    const json = {
      color: {
        $type: "color",
        brand: { $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000ff" } },
        link: { $value: { $ref: "#/color/brand/$value" } },
        mixed: { $value: { colorSpace: "srgb", components: [1, 0, 0], hex: { $ref: "#/color/brand/$value/hex" } } },
      },
    };
    expect(parseJsonTokens(json)).toEqual([
      { name: "--color-brand", value: "#0000ff" },
      { name: "--color-link", value: "{color.brand}" },
      { name: "--color-mixed", value: "#0000ff" },
    ]);
  });
});

describe("DTCG 2025.10 values: writing", () => {
  it("a no-op round trip (every token, every mode, written back as read) is byte-identical", () => {
    const text = read(DTCG);
    const decls = scanJsonTokens(text).declarations;
    expect(decls.filter((d) => d.object).length).toBeGreaterThan(10);
    for (const d of decls) expect(setJsonTokenValue(text, d.name, d.value, d.mode)).toBe(text);
  });

  it("a colour edit changes only components and hex, on one line, keeping key order", () => {
    const text = read(DTCG);
    const out = setJsonTokenValue(text, "--color-neutral-100", "#123456", "dark");
    const changes = changedLines(text, out);
    expect(changes).toHaveLength(1);
    expect(changes[0]![1]).toBe(changes[0]![0].replace("[0.1451, 0.149, 0.1686]", "[0.0706, 0.2039, 0.3373]").replace('"#25262b"', '"#123456"'));
    expect(parseJsonTokens(JSON.parse(out)).find((t) => t.name === "--color-neutral-100")!.themes).toEqual({ dark: "#123456" });
  });

  it("splices only the changed parts of a multi-line colour, and adds alpha when it needs one", () => {
    const text = `{\n  "c": {\n    "$type": "color",\n    "$value": {\n      "colorSpace": "srgb",\n      "components": [1, 0, 0],\n      "hex": "#FF0000"\n    }\n  }\n}\n`;
    const out = setJsonTokenValue(text, "--c", "#ff8000");
    expect(changedLines(text, out)).toEqual([
      ['      "components": [1, 0, 0],', '      "components": [1, 0.502, 0],'],
      ['      "hex": "#FF0000"', '      "hex": "#FF8000"'],
    ]);
    const withAlpha = setJsonTokenValue(text, "--c", "#ff000080");
    expect(changedLines(text, withAlpha)).toEqual([['      "hex": "#FF0000"', '      "hex": "#FF0000", "alpha": 0.502']]);
  });

  it("writes oklch colours in oklch, converting other notations", () => {
    const text = `{ "c": { "$type": "color", "$value": { "colorSpace": "oklch", "components": [0.5, 0.1, 200] } } }`;
    expect(setJsonTokenValue(text, "--c", "oklch(0.7 0.12 250)")).toBe(
      `{ "c": { "$type": "color", "$value": { "colorSpace": "oklch", "components": [0.7, 0.12, 250] } } }`,
    );
    const white = setJsonTokenValue(text, "--c", "#ffffff");
    expect(JSON.parse(white).c.$value.components[0]).toBeCloseTo(1, 3);
  });

  it("a dimension edit changes only value and unit", () => {
    const text = read(DTCG);
    const out = setJsonTokenValue(text, "--space-gutter", "24px");
    expect(changedLines(text, out)).toEqual([
      ['    "gutter": { "$value": { "value": 1.5, "unit": "rem" } }', '    "gutter": { "$value": { "value": 24, "unit": "px" } }'],
    ]);
    expect(() => setJsonTokenValue(text, "--space-gutter", "50%")).toThrow(JsonTokenError);
  });

  it("a whole-token $ref takes a new alias as a new pointer", () => {
    const text = read(DTCG);
    const out = setJsonTokenValue(text, "--color-accent", "{color.brand.500}");
    expect(changedLines(text, out)).toEqual([
      ['    "accent": { "$value": { "$ref": "#/color/brand/600/$value" } },', '    "accent": { "$value": { "$ref": "#/color/brand/500/$value" } },'],
    ]);
  });

  it("adds a new mode in the base value's object shape", () => {
    const text = `{ "c": { "$type": "color", "$value": { "colorSpace": "srgb", "components": [1, 1, 1], "hex": "#ffffff" } } }`;
    const out = setJsonTokenValue(text, "--c", "#000000", "dark");
    expect(JSON.parse(out).c.$extensions.mode.dark).toEqual({ colorSpace: "srgb", components: [0, 0, 0], hex: "#000000" });
    expect(parseJsonTokens(JSON.parse(out))[0]!.themes).toEqual({ dark: "#000000" });
  });

  it("a string base value with an object-valued mode reads and writes that mode in place", () => {
    const text = `{ "c": { "$type": "color", "$value": "#ffffff", "$extensions": { "mode": { "dark": { "colorSpace": "srgb", "components": [0, 0, 0], "hex": "#000000" } } } } }`;
    expect(parseJsonTokens(JSON.parse(text))[0]!.themes).toEqual({ dark: "#000000" });
    const out = setJsonTokenValue(text, "--c", "#ffffff", "dark");
    expect(JSON.parse(out).c.$extensions.mode.dark).toEqual({ colorSpace: "srgb", components: [1, 1, 1], hex: "#ffffff" });
  });

  it("property-level $ref and $extends are read-only with a reason", () => {
    const text = JSON.stringify({
      color: {
        $type: "color",
        brand: { $value: { colorSpace: "srgb", components: [0, 0, 1], hex: "#0000ff" } },
        mixed: { $value: { colorSpace: "srgb", components: [1, 0, 0], hex: { $ref: "#/color/brand/$value/hex" } } },
      },
      ext: { $extends: "{color}", $type: "color", x: { $value: { colorSpace: "srgb", components: [0, 0, 0], hex: "#000000" } } },
    });
    const decls = scanJsonTokens(text).declarations;
    expect(decls.find((d) => d.name === "--color-mixed")!.readOnly).toMatch(/\$ref/);
    expect(decls.find((d) => d.name === "--ext-x")!.readOnly).toMatch(/\$extends/);
    expect(decls.find((d) => d.name === "--color-brand")!.readOnly).toBeUndefined();
    expect(() => setJsonTokenValue(text, "--color-mixed", "#ffffff")).toThrow(/\$ref/);
    expect(() => setJsonTokenValue(text, "--ext-x", "#ffffff")).toThrow(/\$extends/);
  });
});

describe("DTCG 2025.10 values through the engine's token writes", () => {
  it("setTokenValue: every definition written back (and a colour in another notation) changes no bytes", async () => {
    const root = project(DTCG);
    const before = read(root);
    let writes = 0;
    for (const t of readTokenModel(root)) {
      for (const d of t.definitions) {
        await setTokenValue(root, { name: t.name, value: d.value, mode: d.mode });
        writes++;
      }
    }
    expect(writes).toBeGreaterThan(10);
    // Same colour, other notation: the splice runs and finds nothing to change.
    await setTokenValue(root, { name: "--color-brand-500", value: "rgb(59 91 219)" });
    expect(read(root)).toBe(before);
  });

  it("a dark-mode edit through setTokenValue is a one-line diff in tokens.json", async () => {
    const root = project(DTCG);
    const before = read(root);
    const r = await setTokenValue(root, { name: "--color-neutral-100", value: "#123456", mode: "dark" });
    expect(r.tokensFile).toBe("tokens.json");
    expect(changedLines(before, read(root))).toHaveLength(1);
    expect(readTokenModel(root).find((e) => e.name === "--color-neutral-100")!.values).toEqual({ base: "#f1f3f5", dark: "#123456" });
  });

  it("an alias by $ref keeps pointing after its target is edited or renamed", async () => {
    const root = project(DTCG);
    await setTokenValue(root, { name: "--color-brand-600", value: "#ff3366" });
    expect(readTokenModel(root).find((e) => e.name === "--color-accent")!.resolved.base).toBe("#ff3366");
    await renameToken(root, { from: "--color-brand-600", to: "--color-brand-650" });
    expect(read(root)).toContain('"accent": { "$value": { "$ref": "#/color/brand/650/$value" } }');
    const accent = readTokenModel(root).find((e) => e.name === "--color-accent")!;
    expect(accent.aliases.base![0]).toBe("--color-brand-650");
    expect(accent.resolved.base).toBe("#ff3366");
  });
});

describe("CSS to DTCG objects", () => {
  it("converts colours to their natural space with hex for sRGB", () => {
    expect(cssToDtcgColor("#2b59ff")).toEqual({ colorSpace: "srgb", components: [0.1686, 0.349, 1], hex: "#2b59ff" });
    expect(cssToDtcgColor("rgb(255 0 0 / 0.5)")).toEqual({ colorSpace: "srgb", components: [1, 0, 0], alpha: 0.5, hex: "#ff0000" });
    expect(cssToDtcgColor("oklch(62% 0.19 262)")).toEqual({ colorSpace: "oklch", components: [0.62, 0.19, 262] });
    expect(cssToDtcgColor("hsl(220 80% 50%)")).toEqual({ colorSpace: "hsl", components: [220, 80, 50] });
    expect(cssToDtcgColor("var(--x)")).toBeUndefined();
    expect(cssToDtcgDimension("16px")).toEqual({ value: 16, unit: "px" });
    expect(cssToDtcgDimension("1.25rem")).toEqual({ value: 1.25, unit: "rem" });
    expect(cssToDtcgDimension("2em")).toBeUndefined();
  });
});

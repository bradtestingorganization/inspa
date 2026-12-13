/**
 * TK-7 (#1695): token modes from a DTCG Resolver Module 2025.10 file. The fixture is TK-fx2's
 * `tokens-resolver` (#1691): a base set, a `theme` modifier (light default, dark), a brand × theme
 * matrix resolver beside it, and `src/tokens.css` generated from the single-modifier resolver.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { discoverTokens } from "./context.js";
import { setTokenValue, TokenValueError } from "./edit/token-value.js";
import { readTokenModel } from "./token-model.js";
import { readResolverLayout } from "./token-resolver.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../test/fixtures/tokens-resolver");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(drop: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-tokens-resolver-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  for (const f of drop) rmSync(path.join(dir, f));
  return dir;
}

const read = (dir: string, f: string) => readFileSync(path.join(dir, f), "utf8");

/** Lines of `a` and `b` that differ (same line count assumed). */
function changedLines(a: string, b: string): string[] {
  const x = a.split("\n");
  const y = b.split("\n");
  expect(y.length).toBe(x.length);
  return y.filter((l, i) => l !== x[i]);
}

describe("resolver layout", () => {
  it("maps a single modifier's contexts to modes (default is base) and marks a matrix read-only", () => {
    const dir = project();
    const layout = readResolverLayout(dir, ["brand.resolver.json", "tokens.resolver.json"])!;
    const single = layout.resolvers.find((r) => r.file === "tokens.resolver.json")!;
    expect(single.readOnly).toBeUndefined();
    expect(single.modeMap).toEqual({ base: "theme:light", dark: "theme:dark" });
    expect(single.layers).toEqual({ base: ["tokens/base.json", "tokens/theme/light.json"], dark: ["tokens/theme/dark.json"] });
    const matrix = layout.resolvers.find((r) => r.file === "brand.resolver.json")!;
    expect(matrix.modifiers).toEqual({ brand: ["tidewater", "harbour"], theme: ["light", "dark"] });
    expect(matrix.readOnly).toMatch(/2 modifiers \(brand × theme\)/);
    // Shared theme files stay editable through the single resolver; brand files only the matrix lists are read-only.
    const byFile = Object.fromEntries(layout.files.map((f) => [f.file, f]));
    expect(byFile["tokens/theme/dark.json"]).toMatchObject({ mode: "dark", resolver: "tokens.resolver.json" });
    expect(byFile["tokens/theme/dark.json"]!.readOnly).toBeUndefined();
    expect(byFile["tokens/brand/harbour.json"]).toMatchObject({ mode: "harbour", resolver: "brand.resolver.json" });
    expect(byFile["tokens/brand/harbour.json"]!.readOnly).toBeDefined();
  });
});

describe("model from a resolver (AC1)", () => {
  it("lists light (base) and dark from the theme modifier, with each mode's source file", () => {
    const dir = project();
    const set = discoverTokens(dir);
    expect(set.resolver?.resolvers.find((r) => r.file === "tokens.resolver.json")?.modeMap).toEqual({ base: "theme:light", dark: "theme:dark" });
    const model = readTokenModel(dir);
    const brand = model.find((t) => t.name === "--color-brand-500")!;
    expect(brand.values).toEqual({ base: "#3b5bdb", dark: "#748ffc" });
    const json = brand.definitions.filter((d) => d.format === "json");
    expect(json.map((d) => [d.file, d.mode, d.line])).toEqual([
      ["tokens/theme/light.json", "base", 5],
      ["tokens/theme/dark.json", "dark", 5],
    ]);
    // The generated CSS's definitions point at the resolver file an edit in that mode writes.
    const css = brand.definitions.filter((d) => d.file === "src/tokens.css");
    expect(css.map((d) => [d.mode, d.generatedFrom])).toEqual([
      ["base", "tokens/theme/light.json"],
      ["dark", "tokens/theme/dark.json"],
    ]);
    // The base set's alias resolves through the default context's files; base-set tokens have only base (the golden).
    const accent = model.find((t) => t.name === "--color-accent")!;
    expect(accent.resolved.base).toBe("#2f4ac0");
    expect(Object.keys(accent.values)).toEqual(["base"]);
  });
});

describe("modes come from the resolver itself (no generated CSS)", () => {
  it("reads base and dark from the JSON files alone, and a dark edit changes one line of dark.json", async () => {
    const dir = project(["src/tokens.css", "brand.resolver.json"]);
    const model = readTokenModel(dir);
    expect([...new Set(model.flatMap((t) => Object.keys(t.values)))].sort()).toEqual(["base", "dark"]);
    const brand = model.find((t) => t.name === "--color-brand-500")!;
    expect(brand.values).toEqual({ base: "#3b5bdb", dark: "#748ffc" });
    expect(brand.file).toBe("tokens/theme/light.json");
    const light = read(dir, "tokens/theme/light.json");
    const dark = read(dir, "tokens/theme/dark.json");
    const r = await setTokenValue(dir, { name: "--color-brand-500", value: "#ff0000", mode: "dark" });
    expect(r.files).toEqual(["tokens/theme/dark.json"]);
    expect(changedLines(dark, read(dir, "tokens/theme/dark.json"))).toHaveLength(1);
    expect(read(dir, "tokens/theme/light.json")).toBe(light);
  });
});

describe("edits through a resolver (AC2)", () => {
  it("a dark edit changes one line in theme/dark.json (and the generated CSS), nothing else", async () => {
    const dir = project();
    const before = {
      light: read(dir, "tokens/theme/light.json"),
      dark: read(dir, "tokens/theme/dark.json"),
      base: read(dir, "tokens/base.json"),
      css: read(dir, "src/tokens.css"),
    };
    const r = await setTokenValue(dir, { name: "--color-brand-500", value: "#ff0000", mode: "dark" });
    expect(r.tokensFile).toBe("tokens/theme/dark.json");
    expect(r.files).toEqual(["tokens/theme/dark.json", "src/tokens.css"]);
    expect(r.previous).toBe("#748ffc");
    const lines = changedLines(before.dark, read(dir, "tokens/theme/dark.json"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"hex": "#ff0000"');
    expect(read(dir, "tokens/theme/light.json")).toBe(before.light);
    expect(read(dir, "tokens/base.json")).toBe(before.base);
    expect(changedLines(before.css, read(dir, "src/tokens.css"))).toEqual(["  --color-brand-500: #ff0000;"]);
    expect(readTokenModel(dir).find((t) => t.name === "--color-brand-500")!.values).toEqual({ base: "#3b5bdb", dark: "#ff0000" });
  });

  it("a base (light) edit lands in theme/light.json; a base-set token in base.json", async () => {
    const dir = project();
    const dark = read(dir, "tokens/theme/dark.json");
    const r = await setTokenValue(dir, { name: "--color-brand-500", value: "#000000", mode: "light" });
    expect(r.tokensFile).toBe("tokens/theme/light.json");
    expect(read(dir, "tokens/theme/dark.json")).toBe(dark);
    const g = await setTokenValue(dir, { name: "--space-gutter", value: "2rem" });
    expect(g.tokensFile).toBe("tokens/base.json");
    expect(read(dir, "tokens/base.json")).toContain('"gutter": { "$value": { "value": 2, "unit": "rem" } }');
  });

  it("a dark edit of a token no dark file defines goes to the context's last source", async () => {
    const dir = project();
    const base = read(dir, "tokens/base.json");
    const r = await setTokenValue(dir, { name: "--color-accent", value: "var(--color-brand-500)", mode: "dark" });
    expect(r.tokensFile).toBe("tokens/theme/dark.json");
    expect(read(dir, "tokens/base.json")).toBe(base);
    expect(read(dir, "tokens/theme/dark.json")).toContain('"accent": { "$value": "{color.brand.500}" }');
    // The generated CSS got the dark value too (live preview), in its own var() shape.
    const accent = readTokenModel(dir).find((t) => t.name === "--color-accent")!;
    expect(accent.values.dark).toBe("var(--color-brand-500)");
    expect(accent.definitions.find((d) => d.file === "tokens/theme/dark.json")?.mode).toBe("dark");
  });

  it("a no-op edit writes nothing", async () => {
    const dir = project();
    const dark = read(dir, "tokens/theme/dark.json");
    await setTokenValue(dir, { name: "--color-brand-500", value: "#748ffc", mode: "dark" });
    expect(read(dir, "tokens/theme/dark.json")).toBe(dark);
  });
});

describe("brand × theme is a read-only matrix (AC3)", () => {
  it("alone: values shown, every edit refused with the reason", async () => {
    const dir = project(["tokens.resolver.json", "src/tokens.css"]);
    const model = readTokenModel(dir);
    const brand = model.find((t) => t.name === "--color-brand-700")!;
    expect(brand.values).toEqual({ harbour: "#66d9e8", base: expect.any(String) });
    for (const d of brand.definitions) expect(d.editable).toEqual({ reason: expect.stringMatching(/brand\.resolver\.json has 2 modifiers \(brand × theme\)/) });
    const before = read(dir, "tokens/theme/dark.json");
    const err = await setTokenValue(dir, { name: "--color-brand-500", value: "#ff0000", mode: "dark" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TokenValueError);
    expect((err as TokenValueError).reason).toBe("read-only");
    expect((err as TokenValueError).message).toMatch(/matrix/);
    expect(read(dir, "tokens/theme/dark.json")).toBe(before);
  });

  it("beside a single resolver: a token only the matrix defines is refused", async () => {
    const dir = project();
    // The single resolver's modes only (the golden): base and dark; the matrix's brand files aren't modes here.
    const model = readTokenModel(dir);
    expect([...new Set(model.flatMap((t) => Object.keys(t.values)))].sort()).toEqual(["base", "dark"]);
    expect(model.find((t) => t.name === "--color-brand-700")).toBeUndefined();
    const err = await setTokenValue(dir, { name: "--color-brand-700", value: "#ff0000", mode: "dark" }).catch((e: unknown) => e);
    expect((err as TokenValueError).reason).toBe("read-only");
  });
});

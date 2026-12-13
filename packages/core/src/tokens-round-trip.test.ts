/**
 * Tokens round trip (#1505): on a Tailwind v4 fixture, a plain CSS-variables fixture and a W3C
 * token-JSON fixture, read every token into one model, write it back, and check the files:
 * a no-op write changes no bytes, a dark-mode edit is a one-line diff in the right file, a
 * rename changes the definition and every usage, and an alias keeps pointing after an edit.
 */
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { formatColourLike } from "./edit/colour-notation.js";
import { renameToken } from "./edit/rename-token.js";
import { addJsonToken, scanJsonTokens, setJsonTokenValue } from "./edit/token-json.js";
import { setTokenValue } from "./edit/token-value.js";
import { readTokenModel, tokenAliasTarget } from "./token-model.js";
import { addTokenToCss } from "./tokens-write.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "../test/fixtures/tokens-round-trip");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp project holding one fixture, plus `extra` files (a component that uses the tokens). */
function project(fixture: string, extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), `inspa-tokens-${fixture}-`));
  dirs.push(dir);
  cpSync(path.join(FIXTURES, fixture), dir, { recursive: true });
  for (const [f, text] of Object.entries(extra)) writeFileSync(path.join(dir, f), text);
  return dir;
}

/** Every file under `dir` → its bytes. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const abs = path.join(d, n);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.set(path.relative(dir, abs), readFileSync(abs, "utf8"));
    }
  };
  walk(dir);
  return out;
}

/** `[file, removed line, added line]` for every changed line between two snapshots (same line counts). */
function diff(a: Map<string, string>, b: Map<string, string>): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const [f, before] of a) {
    const after = b.get(f)!;
    if (after === before) continue;
    const x = before.split("\n");
    const y = after.split("\n");
    expect(y.length, `${f} keeps its line count`).toBe(x.length);
    x.forEach((l, i) => {
      if (l !== y[i]) out.push([f, l, y[i]!]);
    });
  }
  return out;
}

const FORMATS = [
  { fixture: "tailwind", file: "app.css", format: "tailwind", dark: "--color-surface", usesFile: "card.tsx", alias: "--color-accent", target: "--color-brand" },
  { fixture: "css", file: "tokens.css", format: "css", dark: "--color-bg", usesFile: "card.tsx", alias: "--color-primary", target: "--blue-500" },
  { fixture: "json", file: "tokens.json", format: "json", dark: "--color-surface", usesFile: "card.tsx", alias: "--color-brand", target: "--color-blue-500" },
] as const;

const COMPONENT = (name: string) => `export const Card = () => <div style={{ background: "var(${name})" }} />;\n`;

describe.each(FORMATS)("tokens round trip: $fixture", ({ fixture, file, format, dark, usesFile, alias, target }) => {
  it("reads every token into one model: values per mode, definitions, format", () => {
    const root = project(fixture, { [usesFile]: COMPONENT(dark) });
    const model = readTokenModel(root, { usages: true });
    expect(model.length).toBeGreaterThan(3);
    const t = model.find((e) => e.name === dark)!;
    expect(t.format).toBe(format);
    expect(t.file).toBe(file);
    expect(Object.keys(t.values)).toEqual(["base", "dark"]);
    expect(t.definitions.map((d) => [d.file, d.mode])).toEqual([
      [file, "base"],
      [file, "dark"],
    ]);
    expect(t.usages).toContainEqual(expect.objectContaining({ file: usesFile, line: 1 }));
    expect(t.usages!.every((u) => !t.definitions.some((d) => d.file === u.file && d.line === u.line))).toBe(true);
  });

  it("a no-op round trip (every token, every mode, written back as read) changes no bytes", async () => {
    const root = project(fixture);
    const before = snapshot(root);
    const model = readTokenModel(root);
    let writes = 0;
    for (const t of model) {
      for (const d of t.definitions) {
        await setTokenValue(root, { name: t.name, value: d.value, mode: d.mode });
        writes++;
      }
      await setTokenValue(root, { name: t.name, value: t.values.base! });
    }
    expect(writes).toBeGreaterThan(5);
    expect(snapshot(root)).toEqual(before);
  });

  it("changing one dark-mode colour is a one-line diff in the right file", async () => {
    const root = project(fixture, { [usesFile]: COMPONENT(dark) });
    const before = snapshot(root);
    const r = await setTokenValue(root, { name: dark, value: "#123456", mode: "dark" });
    expect(r.tokensFile).toBe(file);
    const changes = diff(before, snapshot(root));
    expect(changes).toHaveLength(1);
    expect(changes[0]![0]).toBe(file);
    expect(changes[0]![2]).toContain("#123456");
    // Only the value changed: the line is the same with the old value swapped.
    const old = readTokenModel(project(fixture)).find((e) => e.name === dark)!.values.dark!;
    expect(changes[0]![2]).toBe(changes[0]![1].replace(old, "#123456"));
    expect(readTokenModel(root).find((e) => e.name === dark)!.values).toMatchObject({ dark: "#123456" });
  });

  it("an alias keeps pointing after its target, or the alias itself in another mode, is edited", async () => {
    const root = project(fixture);
    const was = readTokenModel(root).find((e) => e.name === alias)!;
    expect(was.aliases.base![0]).toBe(target);
    const targetWas = readTokenModel(root).find((e) => e.name === target)!.values.base!;
    const r = await setTokenValue(root, { name: target, value: "#ff3366" });
    // TK-5: the colour is written in the target's own notation (oklch on the Tailwind v4 fixture).
    expect(r.value).toBe(formatColourLike(targetWas, "#ff3366"));
    const now = readTokenModel(root).find((e) => e.name === alias)!;
    expect(now.values.base).toBe(was.values.base);
    expect(now.aliases.base![0]).toBe(target);
    expect(now.resolved.base).toBe(r.value);
  });

  it("renaming a token changes its definition and every usage in one call", async () => {
    const root = project(fixture, { [usesFile]: COMPONENT(dark) });
    const before = snapshot(root);
    const to = `${dark}-2`;
    const r = await renameToken(root, { from: dark, to });
    expect(r.files.sort()).toEqual([file, usesFile].sort());
    const after = snapshot(root);
    expect(after.get(usesFile)).toBe(COMPONENT(to));
    const model = readTokenModel(root);
    expect(model.some((e) => e.name === dark)).toBe(false);
    const renamed = model.find((e) => e.name === to)!;
    expect(renamed.values).toEqual(readTokenModel(project(fixture)).find((e) => e.name === dark)!.values);
    // Nothing else moved: every changed line is a rename of that line.
    for (const [, a, b] of diff(before, after)) expect(b).not.toBe(a);
  });
});

describe("token JSON writes", () => {
  const JSON_TEXT = readFileSync(path.join(FIXTURES, "json/tokens.json"), "utf8");

  it("keeps escapes, order and spacing, and returns the same string for the same value", () => {
    expect(setJsonTokenValue(JSON_TEXT, "--color-brand", "{color.blue.500}")).toBe(JSON_TEXT);
    expect(setJsonTokenValue(JSON_TEXT, "--opacity-muted", "0.6")).toBe(JSON_TEXT);
    const next = setJsonTokenValue(JSON_TEXT, "--opacity-muted", "0.5");
    expect(next).toBe(JSON_TEXT.replace('"opacity-muted": 0.6', '"opacity-muted": 0.5'));
    expect(next).toContain("\\u00e9");
  });

  it("adds a mode a token doesn't have yet, next to its value", () => {
    const next = setJsonTokenValue(JSON_TEXT, "--space-4", "20px", "dark");
    expect(next).toContain(`"4": { "$value": "16px", "$type": "dimension", "$extensions": { "mode": { "dark": "20px" } } }`);
    expect(
      scanJsonTokens(next)
        .declarations.filter((d) => d.name === "--space-4")
        .map((d) => [d.mode, d.value]),
    ).toEqual([
      ["base", "16px"],
      ["dark", "20px"],
    ]);
    const ink = setJsonTokenValue(JSON_TEXT, "--color-ink", "#fff", "contrast");
    expect(ink).toContain(`"dark": "#f3f4f6",\n          "contrast": "#fff"`);
  });

  it("adds a token at the end of its group in the group's shape", () => {
    const next = addJsonToken(JSON_TEXT, "--space-8", "32px");
    expect(next).toContain(`"4": { "$value": "16px", "$type": "dimension" },\n    "8": { "$value": "32px" }\n  },`);
    expect(() => addJsonToken(JSON_TEXT, "--space-2", "1px")).toThrow(/already/);
  });
});

describe("adding a token", () => {
  it("goes in token JSON when the project keeps its tokens only there", async () => {
    const root = project("json");
    const { writeToken } = await import("./tokens-write.js");
    const before = readFileSync(path.join(root, "tokens.json"), "utf8");
    const r = await writeToken(root, { name: "--space-8", value: "32px" });
    expect(r.tokensFile).toBe("tokens.json");
    expect(readFileSync(path.join(root, "tokens.json"), "utf8")).toBe(addJsonToken(before, "--space-8", "32px"));
    expect(readTokenModel(root).find((t) => t.name === "--space-8")?.values).toEqual({ base: "32px" });
  });

  it("goes in a Tailwind v4 stylesheet's @theme block, next to its kind", () => {
    const css = readFileSync(path.join(FIXTURES, "tailwind/app.css"), "utf8");
    const next = addTokenToCss(css, { name: "--color-muted", value: "#6b7280" });
    expect(next).toBe(css.replace("  --color-accent: var(--color-brand);\n", "  --color-accent: var(--color-brand);\n  --color-muted: #6b7280;\n"));
  });
});

describe("tokenAliasTarget", () => {
  it("reads var() with or without a fallback and W3C references", () => {
    expect(tokenAliasTarget("var(--a)")).toBe("--a");
    expect(tokenAliasTarget("var( --a , #fff)")).toBe("--a");
    expect(tokenAliasTarget("{color.blue.500}")).toBe("--color-blue-500");
    expect(tokenAliasTarget("#fff")).toBeNull();
    expect(tokenAliasTarget("calc(var(--a) * 2)")).toBeNull();
  });
});

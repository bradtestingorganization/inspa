// The token fixtures' golden files (TK-fx, #1529) are the contract TK-1 (#1505) tests against, so they are checked
// against the sources here: every entry's file:line holds that name and value, every declaration in the sources has
// an entry, aliases point at tokens that exist, the JSON fixture's built CSS is up to date, today's reader
// (discoverTokens) finds the same tokens, and a dark-mode edit by today's writer changes only that value.
// TK-fx2 (#1691) adds tokens-dtcg2025 (DTCG 2025.10 object values) and tokens-resolver (Resolver Module 2025.10):
// their goldens are checked against the JSON the same way, and each `npm run tokens` runs offline (node: only).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { discoverTokens, loadConfig, setTokenModeValueInCss } from "@inspa/core";
import { describe, expect, it } from "vitest";
import { checkRoundTrip, editOnly, FIXTURES_DIR, readGolden, TOKEN_FIXTURES } from "./token-churn.mjs";

const read = (fixture, file) => readFileSync(join(FIXTURES_DIR, fixture, file), "utf8");
const lineAt = (fixture, source) => {
  const [file, line] = source.split(":");
  return read(fixture, file).split("\n")[Number(line) - 1] ?? "";
};
/** Golden tokens today's reader doesn't read yet, by fixture: the :root/.dark variables behind @theme inline (#1885). */
const NOT_READ_YET = { "tokens-tailwind4": ["--surface"] };
/** The custom property a golden token is in CSS. */
const cssName = (token) => token.css ?? token.name;

for (const fixture of TOKEN_FIXTURES) {
  const golden = readGolden(fixture);
  const json = golden.format === "w3c-design-tokens";
  const dtcg = golden.format.startsWith("dtcg-");
  const entries = golden.tokens.flatMap((t) => Object.entries(t.modes).map(([mode, m]) => ({ token: t, mode, ...m })));

  describe(`${fixture} golden`, () => {
    it("names its fixture, modes and source files", () => {
      expect(golden.fixture).toBe(fixture);
      expect(golden.modes).toEqual(["base", "dark"]);
      for (const file of golden.files) expect(read(fixture, file).length).toBeGreaterThan(0);
      for (const t of golden.tokens) {
        expect(Object.keys(t.modes)).toContain("base");
        for (const mode of Object.keys(t.modes)) expect(golden.modes).toContain(mode);
      }
      expect(new Set(golden.tokens.map((t) => t.name)).size).toBe(golden.tokens.length);
    });

    it("has every entry's name and value on its file:line", () => {
      for (const e of entries) {
        const line = lineAt(fixture, e.source);
        const where = `${e.token.name} (${e.mode}) at ${e.source}: ${line}`;
        if (dtcg) {
          expect(line, where).toMatch(new RegExp(`"${e.token.name.split(".").at(-1)}": \\{.*"\\$value":`));
          expect(line.replace(/\s+/g, ""), where).toContain(JSON.stringify(e.raw).replace(/\s+/g, ""));
        } else if (json) {
          expect(line, where).toContain(`"${e.token.name.split(".").at(-1)}":`);
          expect(line, where).toContain(JSON.stringify(e.value));
        } else {
          expect(line, where).toMatch(new RegExp(`^\\s*${e.token.name}\\s*:\\s*${e.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*;`));
        }
      }
    });

    it("lists every declaration in the sources", () => {
      let declared = 0;
      for (const file of golden.files) {
        const text = read(fixture, file);
        if (dtcg) {
          const walk = (node) =>
            node && typeof node === "object" && "$value" in node
              ? 1 + Object.keys(node.$extensions?.mode ?? {}).length
              : Object.entries(node ?? {}).reduce((n, [k, v]) => n + (k.startsWith("$") ? 0 : walk(v)), 0);
          declared += file.endsWith(".resolver.json") ? 0 : walk(JSON.parse(text));
        } else if (json) {
          const values = [...text.matchAll(/"\$value"\s*:/g)].length;
          const modes = [...text.matchAll(/"mode"\s*:\s*\{([^}]*)\}/g)].reduce((n, m) => n + [...m[1].matchAll(/"[^"]+"\s*:/g)].length, 0);
          declared += values + modes;
          expect(golden.tokens.length).toBe(values);
        } else {
          declared += text.split("\n").filter((l) => /^\s*--[A-Za-z0-9_-]+\s*:/.test(l)).length;
        }
      }
      expect(entries.length).toBe(declared);
    });

    it("has aliases that point at tokens in the file, resolved to plain values", () => {
      const names = new Set(golden.tokens.map((t) => t.name));
      const aliases = entries.filter((e) => e.alias);
      expect(aliases.length).toBeGreaterThan(0);
      for (const e of entries) {
        const ref = dtcg
          ? typeof e.raw === "string"
            ? /^\{([^}]+)\}$/.exec(e.raw)?.[1]
            : /^#\/(.+)\/\$value$/.exec(e.raw?.$ref ?? "")?.[1].replaceAll("/", ".")
          : json
            ? /^\{([^}]+)\}$/.exec(e.value)?.[1]
            : /^var\((--[A-Za-z0-9_-]+)\)$/.exec(e.value)?.[1];
        expect(e.alias, e.token.name).toBe(ref ?? null);
        if (e.alias) expect(names.has(e.alias), `${e.token.name} -> ${e.alias}`).toBe(true);
        expect(e.resolved, e.token.name).not.toMatch(/var\(|\{/);
      }
    });

    it("is what today's reader finds: names, base values and dark values", () => {
      const root = join(FIXTURES_DIR, fixture);
      const found = new Map(discoverTokens(root, loadConfig(root)).tokens.map((t) => [t.name, t]));
      for (const t of golden.tokens) {
        if (NOT_READ_YET[fixture]?.includes(cssName(t))) continue;
        const f = found.get(cssName(t));
        expect(f, cssName(t)).toBeDefined();
        const css = (v) => (json ? v.replace(/^\{([^}]+)\}$/, (_, r) => `var(--${r.replaceAll(".", "-")})`) : v);
        expect(f.value, cssName(t)).toBe(css(t.modes.base.value));
        expect(f.themes?.dark, cssName(t)).toBe(t.modes.dark ? css(t.modes.dark.value) : undefined);
      }
    });

    // Today's writer edits CSS; the JSON writers are TK-4 (2025.10 objects) and TK-6 (resolver files).
    if (!json && !dtcg) {
      it("comes back byte-identical through today's writer when every value is written back unchanged", () => {
        const file = golden.files[0];
        const css = read(fixture, file);
        let out = css;
        for (const e of entries) out = setTokenModeValueInCss(out, e.token.name, e.value, e.mode);
        expect(checkRoundTrip(css, out)).toMatchObject({ ok: true, kind: "same" });
      });

      it("takes a dark-mode edit by today's writer as a change to that value only, on the golden's line", () => {
        const file = golden.files[0];
        const css = read(fixture, file);
        const dark = entries.filter((e) => e.mode === "dark");
        expect(dark.length).toBeGreaterThan(0);
        for (const e of dark) {
          const after = setTokenModeValueInCss(css, e.token.name, "#ff0066", "dark");
          const r = editOnly(css, after, { name: e.token.name, from: e.value, to: "#ff0066" });
          expect(r, e.token.name).toMatchObject({ ok: true, from: e.value });
          expect(`${file}:${r.diff[0].line}`).toBe(e.source);
        }
      });
    }
  });
}

describe("tokens-json build", () => {
  it("has src/tokens.css up to date with tokens/tokens.json", async () => {
    const { buildCss } = await import(pathToFileURL(join(FIXTURES_DIR, "tokens-json", "build-tokens.mjs")).href);
    expect(read("tokens-json", "src/tokens.css")).toBe(buildCss(JSON.parse(read("tokens-json", "tokens/tokens.json"))));
  });

  it("names each token's custom property as the built CSS does", () => {
    const golden = readGolden("tokens-json");
    const built = read("tokens-json", "src/tokens.css");
    for (const t of golden.tokens) {
      expect(t.css).toBe(`--${t.name.replaceAll(".", "-")}`);
      expect(built).toContain(`  ${t.css}: `);
    }
  });
});

describe("tokens-dtcg2025 (DTCG 2025.10 values)", () => {
  const golden = readGolden("tokens-dtcg2025");
  const by = new Map(golden.tokens.map((t) => [t.name, t]));
  const raw = (name) => by.get(name).modes.base.raw;

  it("has colour objects with and without hex, dimension objects and a font family list", () => {
    expect(raw("color.brand.500")).toMatchObject({ colorSpace: "srgb", hex: "#3b5bdb" });
    expect(by.get("color.brand.500").modes.dark.raw).toMatchObject({ colorSpace: "srgb", hex: "#748ffc" });
    expect(raw("color.neutral.500")).not.toHaveProperty("hex");
    expect(by.get("color.neutral.500").modes.base.value).toBe("color(srgb 0.5255 0.5569 0.5882)");
    expect(raw("space.gutter")).toEqual({ value: 1.5, unit: "rem" });
    expect(Array.isArray(raw("font.display"))).toBe(true);
  });

  it("inherits $type from groups: only font.display declares its own", () => {
    const json = JSON.parse(read("tokens-dtcg2025", "tokens/tokens.json"));
    expect(json.color.$type).toBe("color");
    expect(json.color.brand["500"].$type).toBeUndefined();
    expect(by.get("color.brand.500").type).toBe("color");
    expect(by.get("space.gutter").type).toBe("dimension");
  });

  it("has a {alias}, a whole-token $ref and a read-only property-level $ref", () => {
    expect(raw("color.accent")).toBe("{color.brand.600}");
    expect(raw("button.bg")).toEqual({ $ref: "#/color/accent/$value" });
    expect(by.get("button.bg").modes.base).toMatchObject({ alias: "color.accent", resolved: "#2f4ac0" });
    const readOnly = golden.tokens.filter((t) => t.readOnly);
    expect(readOnly.map((t) => t.name)).toEqual(["color.focus"]);
    expect(JSON.stringify(readOnly[0].modes.base.raw)).toContain('"$ref":"#/color/brand/600/$value/components/0"');
    expect(readOnly[0].modes.base).toMatchObject({ alias: null, resolved: "color(srgb 0.1843 0.4471 0.5216)" });
  });
});

describe("tokens-resolver (Resolver Module 2025.10)", () => {
  const golden = readGolden("tokens-resolver");
  const resolver = JSON.parse(read("tokens-resolver", "tokens.resolver.json"));

  it("maps the single theme modifier to inspa modes: base is its default context", () => {
    expect(Object.keys(resolver.modifiers)).toEqual(["theme"]);
    expect(resolver.modifiers.theme.default).toBe("light");
    expect(golden.modeMap).toEqual({ base: "theme:light", dark: "theme:dark" });
    expect(golden.files).toEqual(["tokens.resolver.json", "tokens/base.json", "tokens/theme/light.json", "tokens/theme/dark.json"]);
  });

  it("puts each mode's value in the file of the context that defines it", () => {
    const brand = golden.tokens.find((t) => t.name === "color.brand.600");
    expect(brand.modes.base.source).toMatch(/^tokens\/theme\/light\.json:/);
    expect(brand.modes.dark.source).toMatch(/^tokens\/theme\/dark\.json:/);
    for (const t of golden.tokens.filter((t) => !t.modes.dark)) expect(t.modes.base.source).toMatch(/^tokens\/base\.json:/);
  });

  it("lists the brand x theme resolver as read-only, over files that exist", () => {
    const brand = JSON.parse(read("tokens-resolver", "brand.resolver.json"));
    expect(Object.keys(brand.modifiers).length).toBeGreaterThan(1);
    expect(golden.readOnly).toEqual([
      expect.objectContaining({ resolver: "brand.resolver.json", modifiers: { brand: ["tidewater", "harbour"], theme: ["light", "dark"] } }),
    ]);
    for (const f of golden.readOnly[0].files) expect(read("tokens-resolver", f).length).toBeGreaterThan(0);
  });
});

describe("tokens-tailwind4 @theme inline and --color-*: initial", () => {
  const golden = readGolden("tokens-tailwind4");
  const css = read("tokens-tailwind4", "src/app.css");

  it("has an @theme inline alias whose dark value comes from .dark, not @theme", () => {
    const inline = golden.tokens.find((t) => t.inline);
    expect(inline).toMatchObject({ name: "--color-surface", modes: { base: { alias: "--surface", resolved: "#ffffff" } } });
    expect(lineAt("tokens-tailwind4", inline.modes.base.source)).toMatch(/--color-surface: var\(--surface\);/);
    expect(css).toMatch(/@theme inline \{\n {2}--color-surface: var\(--surface\);/);
    const surface = golden.tokens.find((t) => t.name === "--surface");
    expect(surface.modes.dark).toMatchObject({ value: "#1c1d21", resolved: "#1c1d21" });
  });

  it("clears the default palette with --color-*: initial, which is never a token", () => {
    expect(css).toContain("  --color-*: initial;");
    expect(golden.tokens.some((t) => t.name.includes("*"))).toBe(false);
  });
});

describe("npm run tokens", () => {
  for (const fixture of ["tokens-json", "tokens-dtcg2025", "tokens-resolver"]) {
    it(`${fixture}: runs offline (node: built-ins only) and its built CSS is up to date`, () => {
      const dir = join(FIXTURES_DIR, fixture);
      expect(JSON.parse(read(fixture, "package.json")).scripts.tokens).toBe("node build-tokens.mjs");
      const imports = [...read(fixture, "build-tokens.mjs").matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
      expect(imports.length).toBeGreaterThan(0);
      for (const i of imports) expect(i, fixture).toMatch(/^node:/);
      // --check exits 1 if src/tokens.css differs from what the build writes.
      execFileSync(process.execPath, ["build-tokens.mjs", "--check"], { cwd: dir, stdio: "pipe" });
    });
  }

  it("tokens-dtcg2025 and tokens-resolver build every golden token into src/tokens.css, base on :root, dark on [data-theme]", () => {
    for (const fixture of ["tokens-dtcg2025", "tokens-resolver"]) {
      const golden = readGolden(fixture);
      const [root, dark] = read(fixture, "src/tokens.css").split('[data-theme="dark"]');
      for (const t of golden.tokens) {
        expect(root, `${fixture} ${t.css}`).toContain(`  ${t.css}: ${t.modes.base.value};`);
        if (t.modes.dark) expect(dark, `${fixture} ${t.css} dark`).toContain(`  ${t.css}: ${t.modes.dark.value};`);
      }
    }
  });
});

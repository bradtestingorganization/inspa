// The token fixtures' golden files (TK-fx, #1529) are the contract TK-1 (#1505) tests against, so they are checked
// against the sources here: every entry's file:line holds that name and value, every declaration in the sources has
// an entry, aliases point at tokens that exist, the JSON fixture's built CSS is up to date, today's reader
// (discoverTokens) finds the same tokens, and a dark-mode edit by today's writer changes only that value.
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
/** The custom property a golden token is in CSS. */
const cssName = (token) => token.css ?? token.name;

for (const fixture of TOKEN_FIXTURES) {
  const golden = readGolden(fixture);
  const json = golden.format === "w3c-design-tokens";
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
        if (json) {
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
        if (json) {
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
        const ref = json ? /^\{([^}]+)\}$/.exec(e.value)?.[1] : /^var\((--[A-Za-z0-9_-]+)\)$/.exec(e.value)?.[1];
        expect(e.alias, e.token.name).toBe(ref ?? null);
        if (e.alias) expect(names.has(e.alias), `${e.token.name} -> ${e.alias}`).toBe(true);
        expect(e.resolved, e.token.name).not.toMatch(/var\(|\{/);
      }
    });

    it("is what today's reader finds: names, base values and dark values", () => {
      const root = join(FIXTURES_DIR, fixture);
      const found = new Map(discoverTokens(root, loadConfig(root)).tokens.map((t) => [t.name, t]));
      for (const t of golden.tokens) {
        const f = found.get(cssName(t));
        expect(f, cssName(t)).toBeDefined();
        const css = (v) => (json ? v.replace(/^\{([^}]+)\}$/, (_, r) => `var(--${r.replaceAll(".", "-")})`) : v);
        expect(f.value, cssName(t)).toBe(css(t.modes.base.value));
        expect(f.themes?.dark, cssName(t)).toBe(t.modes.dark ? css(t.modes.dark.value) : undefined);
      }
    });

    if (!json) {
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

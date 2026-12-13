// The no-churn checker (e2e/token-churn.mjs, TK-fx #1529 and TK-fx2 #1691): an identity writer passes on every token fixture, and
// writers that reformat, reorder or rename fail with that label. editOnly accepts a one-value edit and nothing more.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFixtures, classify, declaredNames, editOnly, FIXTURES_DIR, readGolden, roundTrip, TOKEN_FIXTURES } from "./token-churn.mjs";

const sources = TOKEN_FIXTURES.flatMap((fixture) =>
  readGolden(fixture).files.map((file) => ({ fixture, file, text: readFileSync(join(FIXTURES_DIR, fixture, file), "utf8") })),
);

/** Writers that churn, each the way a careless serializer would. */
const BAD = {
  // Re-indents with tabs (a pretty-printer with other settings).
  reformat: (text) => text.replace(/^ {2}/gm, "\t"),
  // Swaps the first two token declarations (a writer that sorts or rebuilds from a map).
  reorder: (text) => {
    const lines = text.split("\n");
    // A CSS declaration, a JSON token (`$type` or `$value` first), or a resolver context (`"light": [{ "$ref" … }]`).
    const i = lines.findIndex((l) => /^\s*(--[\w-]+\s*:|"[^"]+"\s*:\s*\{\s*"\$(type|value)"|"[^"]+"\s*:\s*\[\{\s*"\$ref")/.test(l));
    [lines[i], lines[i + 1]] = [lines[i + 1], lines[i]];
    return lines.join("\n");
  },
  // Renames the first token (a writer that normalizes names); in a resolver file, the first context.
  rename: (text) => text.replace(/--color-brand-500|"500"|"light"/, (m) => (m.startsWith("--") ? "--color-brand-five" : '"five"')),
};

describe("roundTrip", () => {
  it("passes an identity writer on every token fixture", async () => {
    const results = await checkFixtures((text) => text);
    expect(results.map((r) => `${r.fixture}/${r.file}`)).toEqual(sources.map((s) => `${s.fixture}/${s.file}`));
    for (const r of results) expect(r, `${r.fixture}/${r.file}`).toMatchObject({ ok: true, kind: "same", diff: [] });
  });

  for (const [kind, writer] of Object.entries(BAD)) {
    for (const s of sources) {
      it(`fails a writer that does a ${kind} on ${s.fixture}/${s.file}`, async () => {
        const r = await roundTrip(s.text, writer, s.file);
        expect(r.ok).toBe(false);
        expect(r.kind).toBe(kind);
        expect(r.diff.length).toBeGreaterThan(0);
      });
    }
  }

  it("fails a writer that only adds or drops a trailing newline", async () => {
    const r = await roundTrip(sources[0].text, (t) => t.trimEnd());
    expect(r).toMatchObject({ ok: false, kind: "reformat" });
  });

  it("fails a writer that changes a value with no edit asked", async () => {
    const r = await roundTrip(sources[1].text, (t) => t.replace("#3b5bdb", "#3b5bdc"));
    expect(r).toMatchObject({ ok: false, kind: "changed" });
  });
});

describe("classify and declaredNames", () => {
  it("names the declarations of CSS and JSON token files in order", () => {
    expect(declaredNames(":root {\n  --a: 1;\n  --b: var(--a);\n}\n")).toEqual(["--a", "--b"]);
    expect(declaredNames('{ "color": { "a": { "$value": "#fff" } } }')).toEqual(["color", "a", "$value"]);
  });

  it("tells reformat, reorder, rename and changed apart", () => {
    const css = ":root {\n  --a: 1;\n  --b: 2;\n}\n";
    expect(classify(css, css)).toBe("same");
    expect(classify(css, ":root{--a:1;--b:2;}\n")).toBe("reformat");
    expect(classify(css, ":root {\n  --b: 2;\n  --a: 1;\n}\n")).toBe("reorder");
    expect(classify(css, ":root {\n  --a: 1;\n  --c: 2;\n}\n")).toBe("rename");
    expect(classify(css, ":root {\n  --a: 1;\n  --b: 3;\n}\n")).toBe("changed");
  });
});

describe("editOnly", () => {
  const css = ':root {\n  --color-brand-500: #3b5bdb;\n}\n\n[data-theme="dark"] {\n  --color-brand-500: #748ffc; /* night */\n}\n';
  const json = '{\n  "500": { "$type": "color", "$value": "#3b5bdb", "$extensions": { "mode": { "dark": "#748ffc" } } }\n}\n';

  it("accepts an edit that changes only that value", () => {
    const after = css.replace("#748ffc", "#ff0066");
    expect(editOnly(css, after, { name: "--color-brand-500", from: "#748ffc", to: "#ff0066" })).toMatchObject({ ok: true, from: "#748ffc" });
    // A new value that shares a prefix with the old one.
    expect(editOnly(css, css.replace("#748ffc", "#74aaaa"), { name: "--color-brand-500", to: "#74aaaa" })).toMatchObject({ ok: true, from: "#748ffc" });
    // A dark value inside a W3C JSON token's $extensions.mode.
    expect(editOnly(json, json.replace('"#748ffc"', '"#ff0066"'), { from: "#748ffc", to: "#ff0066" })).toMatchObject({ ok: true });
  });

  it("rejects an edit to the wrong mode", () => {
    const after = css.replace("#3b5bdb", "#ff0066");
    expect(editOnly(css, after, { name: "--color-brand-500", from: "#748ffc", to: "#ff0066" }).ok).toBe(false);
  });

  it("rejects an edit that also reformats, renames, drops a comment or touches another line", () => {
    const edit = { name: "--color-brand-500", to: "#ff0066" };
    expect(editOnly(css, css.replace("--color-brand-500: #748ffc", "--color-brand-500:#ff0066"), edit)).toMatchObject({ ok: false, kind: "reformat" });
    expect(editOnly(css, css.replace("  --color-brand-500: #748ffc", "  --brand-500: #ff0066"), edit)).toMatchObject({ ok: false, kind: "rename" });
    expect(editOnly(css, css.replace("#748ffc; /* night */", "#ff0066;"), edit)).toMatchObject({ ok: false, kind: "changed" });
    expect(editOnly(css, css.replace("#748ffc", "#ff0066").replace(":root {", ":root{"), edit)).toMatchObject({ ok: false });
    expect(editOnly(css, css, edit)).toMatchObject({ ok: false, kind: "unchanged" });
  });
});

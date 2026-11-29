// The raw-colour lint (#127): what counts, where, and the allowlist ratchet. See lint-raw-hex.mjs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOW_FILE, GENERATED_FILES, isScanned, isTokenFile, main, scanText } from "./lint-raw-hex.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A fixture repo: `files` is `{ path: text }`, `allow` the allowlist (omitted: none checked in). */
function fixture(files, allow) {
  const root = mkdtempSync(join(tmpdir(), "raw-hex-"));
  roots.push(root);
  for (const [path, text] of Object.entries({ ...files, ...(allow ? { [ALLOW_FILE]: JSON.stringify(allow) } : {}) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function run(root, ...argv) {
  const out = [];
  const err = [];
  const code = main(argv, { root, log: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("raw colours outside the token files (#127)", () => {
  it("passes on the repo with the checked-in allowlist", () => {
    const { code, err } = run(REPO);
    expect(err).toBe("");
    expect(code).toBe(0);
  });

  it("allows raw colours in the token files", () => {
    const root = fixture({
      "packages/ui/src/tokens.css": ":root { --paper: #123456; --ink: rgb(0 0 0); }\n",
      "packages/kit/tokens.css": ":root { --sel: #0a84ff; }\n",
    });
    expect(run(root).code).toBe(0);
  });

  it("does not count a generated file's colours, which come from token files and scanned sources (#343)", () => {
    const kitCss = (n) => {
      const decls = Array.from({ length: n }, (_, i) => `  --t-${i}: #${String(i).padStart(6, "0")};`).join("\n");
      return `export const KIT_CSS = ${JSON.stringify(`[data-inspa-overlay=""] {\n${decls}\n}\n`)};\n`;
    };
    const files = {
      "packages/kit/tokens.css": ":root { --sel: #2f5bff; }\n",
      "packages/kit/canvas.css": ".k-sel { color: var(--sel); }\n",
    };
    // The generated file reads more tokens than before: there is no allowlist entry to raise.
    expect(run(fixture({ ...files, "packages/overlay/src/kit-css.ts": kitCss(19) }, {})).code).toBe(0);
    expect(run(fixture({ ...files, "packages/overlay/src/kit-css.ts": kitCss(22) }, {})).code).toBe(0);
    // A raw colour written in the kit's own source still fails, where it is written.
    const { code, err } = run(
      fixture({ ...files, "packages/kit/canvas.css": ".k-sel { color: #e5484d; }\n", "packages/overlay/src/kit-css.ts": kitCss(1) }, {}),
    );
    expect(code).toBe(1);
    expect(err).toContain("packages/kit/canvas.css:1:17: raw colour #e5484d");
    expect(err).not.toContain("kit-css.ts");
  });

  it("lists a generated file only when every source it copies is a token file or scanned", () => {
    for (const [file, sources] of Object.entries(GENERATED_FILES)) {
      expect(isScanned(file), file).toBe(false);
      for (const src of sources) expect(isTokenFile(src) || isScanned(src), `${file} <- ${src}`).toBe(true);
    }
  });

  it("fails on a new raw colour elsewhere, naming the file, the line and the token file", () => {
    const root = fixture({ "packages/ui/src/panel.css": ".a {\n  color: var(--ink);\n  color: #123456;\n}\n" }, {});
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain("packages/ui/src/panel.css:3:10: raw colour #123456");
    expect(err).toContain("packages/ui/src/tokens.css");
  });

  it("fails when an allowlisted file goes over its count", () => {
    const root = fixture(
      { "packages/ui/src/draw.css": ".a { color: #fff; }\n.b { color: #e5484d; }\n" },
      { "packages/ui/src/draw.css": 1 },
    );
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain(`packages/ui/src/draw.css: 2 raw colours, ${ALLOW_FILE} allows 1`);
    expect(err).toContain("packages/ui/src/draw.css:2:13: raw colour #e5484d");
  });

  it("fails when a file goes under its count until --update lowers it", () => {
    const root = fixture(
      { "packages/ui/src/draw.css": ".a { color: #fff; }\n", "packages/ui/src/gone.css": ".a { color: var(--ink); }\n" },
      { "packages/ui/src/draw.css": 3, "packages/ui/src/gone.css": 1 },
    );
    const first = run(root);
    expect(first.code).toBe(1);
    expect(first.err).toContain(`packages/ui/src/draw.css: 1 raw colours, ${ALLOW_FILE} still says 3`);
    expect(first.err).toContain("--update");
    expect(first.err).toContain("any lane may commit this");
    expect(run(root, "--update").code).toBe(0);
    expect(JSON.parse(readFileSync(join(root, ALLOW_FILE), "utf8"))).toEqual({ "packages/ui/src/draw.css": 1 });
    expect(run(root).code).toBe(0);
  });

  it("--update never raises a count; --update --force does", () => {
    const root = fixture({ "packages/ui/src/draw.css": ".a { color: #fff; background: #000; }\n" }, { "packages/ui/src/draw.css": 1 });
    const refused = run(root, "--update");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("only lowers counts");
    expect(JSON.parse(readFileSync(join(root, ALLOW_FILE), "utf8"))).toEqual({ "packages/ui/src/draw.css": 1 });
    expect(run(root, "--update", "--force").code).toBe(0);
    expect(JSON.parse(readFileSync(join(root, ALLOW_FILE), "utf8"))).toEqual({ "packages/ui/src/draw.css": 2 });
  });

  it("skips tests, fixtures, examples and built output", () => {
    for (const path of [
      "packages/ui/src/tokens.test.ts",
      "packages/ui/src/__fixtures__/a.css",
      "packages/ui/test/css.ts",
      "packages/ui/dist/styles.css",
      "packages/ui/node_modules/x/a.css",
      "examples/ledgerly/src/app.css",
      "apps/desktop/src-tauri/target/a.css",
      "packages/ui/src/tokens.css",
      "packages/overlay/src/kit-css.ts",
    ]) {
      expect(isScanned(path), path).toBe(false);
    }
    for (const path of ["packages/kit/canvas.css", "packages/ui/src/panel.css", "packages/core/src/x.ts", "packages/ui/src/App.tsx", "apps/desktop/scripts/a.ts"]) {
      expect(isScanned(path), path).toBe(true);
    }
  });

  it("counts CSS colours but not CSS comments, ids in url() or longer hex runs", () => {
    const css = [
      "/* Draw (#734): the colour #e5484d is fixed */",
      ".a { color: #fff; background: rgba(0, 0, 0, 0.5); fill: url(#fade); }",
      ".b { border-color: hsl(210 50% 40%); color: rgb(var(--x)); width: calc(#{1px}); }",
      ".c { color: #12345; }",
    ].join("\n");
    expect(scanText("packages/ui/src/a.css", css).map((f) => `${f.line}:${f.match}`)).toEqual(["2:#fff", "2:rgba(0", "3:hsl(2"]);
  });

  it("counts colours in TS strings and templates, not in comments or issue references", () => {
    const tsx = [
      "// #fff in a comment, see #127",
      'const a = { color: "#0a84ff" };',
      "const b = `border: 1px solid #ccc; color: ${a.color}`;",
      'const c = "fixed in #184, see #1236";',
      'const d = <div style={{ background: "rgb(1 2 3)" }} title="#abc" />;',
      "const e = 0xfff; /* #000 */",
    ].join("\n");
    expect(scanText("packages/ui/src/a.tsx", tsx).map((f) => `${f.line}:${f.match}`)).toEqual([
      "2:#0a84ff",
      "3:#ccc",
      "5:rgb(1",
      "5:#abc",
    ]);
  });

  it("skips TS lines an allow-raw-hex comment marks as data, but not CSS or a bare marker", () => {
    const ts = [
      'const a = { "slate-50": "#f8fafc" }; // allow-raw-hex: Tailwind palette data',
      "// allow-raw-hex: eyedropper fallback, not a style",
      'const b = "#0a0";',
      'const c = "#1a1";',
      'const d = "#2b2"; // allow-raw-hex:',
      'const e = "#3c3"; /* allow-raw-hex: guardrail outline data */',
    ].join("\n");
    expect(scanText("packages/core/src/tailwind/theme.ts", ts).map((f) => `${f.line}:${f.match}`)).toEqual(["4:#1a1", "5:#2b2"]);
    const css = ".a { color: #fff; /* allow-raw-hex: no */ }";
    expect(scanText("packages/ui/src/a.css", css).map((f) => f.match)).toEqual(["#fff"]);
  });
});

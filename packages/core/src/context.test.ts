import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  PathOutsideRootError,
  buildContext,
  discoverComponents,
  discoverTokens,
  extractMentions,
  findEnclosingComponent,
  loadConfig,
  parseJsonTokens,
  readTokenModel,
  renderPrompt,
  setTokenValue,
  toEditContext,
  resolveInsideRoot,
} from "./index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoRoot = path.resolve(here, "../../../examples/ledgerly");

let root: string;
const write = (rel: string, text: string) => {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};

const TABLE = `import { Pill } from "../components/Pill.js";

export interface TableProps {
  rows: string[];
}

function helper(x: string) {
  return x.toUpperCase();
}

export function Table({ rows }: TableProps) {
  const label = \`{ not a brace }\`;
  return (
    <table className="table">
      <tbody>
        {rows.map((r) => (
          <tr key={r}>
            <td>{helper(r)}</td>
            <td><Pill tone="ok" /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const Footer = () => <p>{"}"}done</p>;
`;

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-ctx-"));
  write("src/billing/Table.tsx", TABLE);
  write("src/components/Pill.tsx", `export function Pill({ tone }: { tone: string }) {\n  return <span className={tone} />;\n}\n`);
  write("src/components/forms/Field.tsx", `export const Field = (p: { label: string }) => <label>{p.label}</label>;\nexport function useField() {}\n`);
  write("src/components/Pill.test.tsx", `export function Nope() {}\n`);
  write("src/styles/tokens.css", `/* --fake: 1px; */\n:root {\n  --color-accent: #2b59ff;\n  --space-2: 8px;\n}\n`);
  write("src/styles/brand.tokens.css", `:root { --brand: hotpink; --color-accent: red; }\n`);
  write("src/tokens.json", JSON.stringify({ "color-accent": "#000", radius: { s: "4px" } }));
  write("node_modules/lib/tokens.css", `:root { --vendor: 1; }\n`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("resolveInsideRoot", () => {
  it("accepts paths inside root", () => {
    expect(resolveInsideRoot(root, "src/billing/Table.tsx")).toBe(path.join(root, "src/billing/Table.tsx"));
  });

  it.each(["../etc/passwd", "src/../../x.tsx", "/etc/passwd", "src/\0x"])("rejects %s", (p) => {
    expect(() => resolveInsideRoot(root, p)).toThrow(PathOutsideRootError);
  });

  it("rejects symlinks that escape root", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "inspa-out-"));
    writeFileSync(path.join(outside, "secret.tsx"), "x");
    try {
      symlinkSync(path.join(outside, "secret.tsx"), path.join(root, "src/link.tsx"));
    } catch {
      return; // symlinks may need privileges on Windows
    }
    expect(() => resolveInsideRoot(root, "src/link.tsx")).toThrow(PathOutsideRootError);
    rmSync(outside, { recursive: true, force: true });
  });

  it("buildContext rejects traversal in src", () => {
    expect(() => buildContext({ root, src: "../../etc/passwd:1" })).toThrow(PathOutsideRootError);
  });
});

describe("discoverTokens", () => {
  it("finds tokens.css, *.tokens.css and tokens.json, CSS first, deduped, skipping node_modules", () => {
    const set = discoverTokens(root);
    expect(set.files).toEqual(["src/styles/brand.tokens.css", "src/styles/tokens.css", "src/tokens.json"]);
    const byName = Object.fromEntries(set.tokens.map((t) => [t.name, t.value]));
    expect(byName).toEqual({
      "--brand": "hotpink",
      "--color-accent": "red",
      "--space-2": "8px",
      "--radius-s": "4px",
    });
    expect(byName["--fake"]).toBeUndefined();
  });

  it("uses config.tokens when given", () => {
    const set = discoverTokens(root, { tokens: ["src/tokens.json"] });
    expect(set.files).toEqual(["src/tokens.json"]);
    expect(set.tokens.map((t) => t.name)).toEqual(["--color-accent", "--radius-s"]);
  });

  it("adds Tailwind v4 @theme tokens after the explicit token files (#749)", () => {
    const tw = mkdtempSync(path.join(tmpdir(), "inspa-tw-"));
    try {
      const put = (rel: string, text: string) => {
        mkdirSync(path.dirname(path.join(tw, rel)), { recursive: true });
        writeFileSync(path.join(tw, rel), text);
      };
      put("src/tokens.css", `:root { --color-brand: #111; }\n`);
      put(
        "src/app.css",
        `@import "tailwindcss";\n:root { --not-theme: 1px; }\n@theme {\n  --color-brand: #f00;\n  --spacing: 0.25rem;\n  --radius-lg: 12px;\n}\n`,
      );
      put("src/plain.css", `.a { color: red; }\n`);
      put("node_modules/tailwindcss/theme.css", `@theme { --color-vendor: #000; }\n`);
      put("dist/assets/app.css", `@theme { --color-built: #000; }\n`);
      const set = discoverTokens(tw);
      expect(set.files).toEqual(["src/tokens.css", "src/app.css"]);
      expect(set.tokens).toEqual([
        { name: "--color-brand", value: "#111", file: "src/tokens.css" },
        { name: "--spacing", value: "0.25rem", file: "src/app.css" },
        { name: "--radius-lg", value: "12px", file: "src/app.css" },
      ]);
      // config.tokens overrides discovery, Tailwind included.
      expect(discoverTokens(tw, { tokens: ["src/tokens.css"] }).files).toEqual(["src/tokens.css"]);
    } finally {
      rmSync(tw, { recursive: true, force: true });
    }
  });

  describe("Tailwind v4 :root/.dark variables behind @theme (#1885)", () => {
    // The shadcn shape: the value in :root with a .dark override, aliased from @theme inline.
    const SHADCN = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-*: initial;
  --color-brand: #3b5bdb;
  --radius-sm: calc(var(--radius) - 4px);
}

:root {
  --surface: var(--gray-0);
  --gray-0: #ffffff;
  --radius: 0.625rem;
  --header-height: 56px;
}

.dark {
  --surface: #1c1d21;
}

.card { --card-pad: var(--pad); --pad: 8px; }

@theme inline {
  --color-surface: var(--surface);
  --color-card: var(--card-pad);
}
`;
    let dir = "";
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "inspa-tw-inline-"));
      mkdirSync(path.join(dir, "src"));
      writeFileSync(path.join(dir, "src/app.css"), SHADCN);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("reads the variables an @theme token reaches, with their dark values, in source order", () => {
      const set = discoverTokens(dir);
      expect(set.files).toEqual(["src/app.css"]);
      expect(set.tokens).toEqual([
        { name: "--color-brand", value: "#3b5bdb", file: "src/app.css" },
        { name: "--radius-sm", value: "calc(var(--radius) - 4px)", file: "src/app.css" },
        { name: "--surface", value: "var(--gray-0)", themes: { dark: "#1c1d21" }, file: "src/app.css" },
        { name: "--gray-0", value: "#ffffff", file: "src/app.css" },
        { name: "--radius", value: "0.625rem", file: "src/app.css" },
        { name: "--color-surface", value: "var(--surface)", file: "src/app.css" },
        { name: "--color-card", value: "var(--card-pad)", file: "src/app.css" },
      ]);
    });

    it("leaves out --color-*: initial, unreferenced :root variables and component-local ones", () => {
      const names = discoverTokens(dir).tokens.map((t) => t.name);
      for (const n of ["--header-height", "--card-pad", "--pad"]) expect(names).not.toContain(n);
      expect(names.some((n) => n.includes("*"))).toBe(false);
    });

    it("keeps a Tailwind file with no variables behind @theme as it was", () => {
      writeFileSync(
        path.join(dir, "src/app.css"),
        `@import "tailwindcss";\n.dark { --color-a: #000; }\n:root { --x: 1px; }\n@theme {\n  --color-a: #fff;\n  --color-b: var(--color-a);\n}\n`,
      );
      expect(discoverTokens(dir).tokens).toEqual([
        { name: "--color-a", value: "#fff", themes: { dark: "#000" }, file: "src/app.css" },
        { name: "--color-b", value: "var(--color-a)", file: "src/app.css" },
      ]);
    });

    it("resolves the @theme inline alias per mode in the token model", () => {
      const model = new Map(readTokenModel(dir).map((e) => [e.name, e]));
      expect(model.get("--color-surface")).toMatchObject({
        values: { base: "var(--surface)" },
        aliases: { base: ["--surface", "--gray-0"], dark: ["--surface"] },
        resolved: { base: "#ffffff", dark: "#1c1d21" },
      });
      // A literal no token on its chain overrides stays base-only.
      expect(model.get("--color-brand")!.resolved).toEqual({ base: "#3b5bdb" });
      expect(model.get("--surface")!.definitions.map((d) => [d.line, d.mode])).toEqual([
        [11, "base"],
        [18, "dark"],
      ]);
    });

    it("edits --surface's dark value in .dark, and never edits --color-*: initial", async () => {
      const r = await setTokenValue(dir, { name: "--surface", value: "#101114", mode: "dark" });
      expect(r.tokensFile).toBe("src/app.css");
      const after = readFileSync(path.join(dir, "src/app.css"), "utf8");
      expect(after).toBe(SHADCN.replace("--surface: #1c1d21;", "--surface: #101114;"));
      await expect(setTokenValue(dir, { name: "--color-*", value: "#000" })).rejects.toThrow();
      expect(readFileSync(path.join(dir, "src/app.css"), "utf8")).toBe(after);
    });
  });

  describe("Next.js globals.css (#1217)", () => {
    // What create-next-app writes (Tailwind v4 template).
    const NEXT_GLOBALS = `@import "tailwindcss";

:root {
  --background: #ffffff;
  --foreground: #171717;
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --font-sans: var(--font-geist-sans);
}

@media (prefers-color-scheme: dark) {
  :root {
    --background: #0a0a0a;
    --foreground: #ededed;
  }
}

body {
  background: var(--background);
  color: var(--foreground);
}
`;
    let dir = "";
    const put = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "inspa-next-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("reads :root tokens and their prefers-color-scheme dark values, plus the @theme tokens", () => {
      put("app/globals.css", NEXT_GLOBALS);
      const set = discoverTokens(dir);
      expect(set.files).toEqual(["app/globals.css"]);
      expect(set.tokens).toEqual([
        { name: "--background", value: "#ffffff", themes: { dark: "#0a0a0a" }, file: "app/globals.css" },
        { name: "--foreground", value: "#171717", themes: { dark: "#ededed" }, file: "app/globals.css" },
        { name: "--color-background", value: "var(--background)", file: "app/globals.css" },
        { name: "--color-foreground", value: "var(--foreground)", file: "app/globals.css" },
        { name: "--font-sans", value: "var(--font-geist-sans)", file: "app/globals.css" },
      ]);
    });

    it("reads any stylesheet's :root in an app with no token file at all", () => {
      put("src/index.css", `:root { --brand: #f00; }\n.card { --card-pad: 8px; }\n`);
      expect(discoverTokens(dir).tokens).toEqual([{ name: "--brand", value: "#f00", file: "src/index.css" }]);
      put("src/tokens.css", `:root { --ink: #111; }\n`);
      expect(discoverTokens(dir).files).toEqual(["src/tokens.css"]);
    });

    it("reads a plain (no Tailwind) globals.css in src/app, styles and src/styles", () => {
      put("src/app/globals.css", `:root { --brand: #f00; }\n.card { --card-pad: 8px; }\n[data-theme="dark"] { --brand: #900; }\n`);
      put("styles/globals.css", `:root { --gap: 4px; }\n`);
      put("src/styles/globals.css", `@media (prefers-color-scheme: dark) { :root { --ink: #eee; } }\n`);
      put("other/globals.css", `:root { --not-next: 1px; }\n`);
      const set = discoverTokens(dir);
      expect(set.files).toEqual(["src/app/globals.css", "src/styles/globals.css", "styles/globals.css"]);
      // Component-local --card-pad (only in .card) is not a token.
      expect(set.tokens).toEqual([
        { name: "--brand", value: "#f00", themes: { dark: "#900" }, file: "src/app/globals.css" },
        { name: "--ink", value: "#eee", themes: { dark: "#eee" }, file: "src/styles/globals.css" },
        { name: "--gap", value: "4px", file: "styles/globals.css" },
      ]);
    });

    it("skips a globals.css with no custom properties", () => {
      put("app/globals.css", `body { margin: 0; }\n.card { --local: 1px; }\n`);
      expect(discoverTokens(dir)).toEqual({ files: [], tokens: [] });
    });

    it("an explicit tokens file wins a name over globals.css, which comes after it", () => {
      put("app/globals.css", NEXT_GLOBALS);
      put("styles/globals.css", `:root { --brand: #00f; --only-globals: 1px; }\n`);
      put("z/tokens.css", `:root { --background: #fafafa; --brand: #0f0; }\n`);
      const set = discoverTokens(dir);
      expect(set.files).toEqual(["z/tokens.css", "app/globals.css", "styles/globals.css"]);
      const byName = Object.fromEntries(set.tokens.map((t) => [t.name, t]));
      expect(byName["--background"]).toEqual({ name: "--background", value: "#fafafa", themes: { dark: "#0a0a0a" }, file: "z/tokens.css" });
      expect(byName["--brand"]).toEqual({ name: "--brand", value: "#0f0", file: "z/tokens.css" });
      expect(byName["--only-globals"]?.file).toBe("styles/globals.css");
      // config.tokens still overrides discovery.
      expect(discoverTokens(dir, { tokens: ["z/tokens.css"] }).files).toEqual(["z/tokens.css"]);
    });
  });

  it("rejects config token paths outside root", () => {
    expect(() => discoverTokens(root, { tokens: ["../x.css"] })).toThrow(PathOutsideRootError);
  });

  it("parses W3C-style nested json", () => {
    expect(parseJsonTokens({ color: { ink: { $value: "#111", $type: "color" } } })).toEqual([{ name: "--color-ink", value: "#111" }]);
  });

  it("reads per-theme values from json $extensions.mode (#747)", () => {
    expect(parseJsonTokens({ color: { bg: { $value: "#fff", $extensions: { mode: { dark: "#000", odd: { x: 1 } } } } } })).toEqual([
      { name: "--color-bg", value: "#fff", themes: { dark: "#000" } },
    ]);
  });

  it("fills themes for CSS files, the :root value as base whatever the block order (#747)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-themes-"));
    try {
      writeFileSync(
        path.join(dir, "tokens.css"),
        '[data-theme="dark"] { --bg: #000; }\n:root { --bg: #fff; --gap: 4px; }\n' +
          "@media (prefers-color-scheme: dark) { :root { --fg: #eee; } }\n:root { --fg: #111; }\n",
      );
      const set = discoverTokens(dir);
      expect(set.tokens).toEqual([
        { name: "--bg", value: "#fff", themes: { dark: "#000" }, file: "tokens.css" },
        { name: "--gap", value: "4px", file: "tokens.css" },
        { name: "--fg", value: "#111", themes: { dark: "#eee" }, file: "tokens.css" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("merges a theme-only file walked first: base and file come from the file with :root (#747)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-themes-"));
    try {
      mkdirSync(path.join(dir, "a"));
      writeFileSync(path.join(dir, "a", "dark.tokens.css"), ".dark { --bg: #000; }\n.theme-ocean { --bg: navy; }\n");
      writeFileSync(path.join(dir, "tokens.css"), ':root { --bg: #fff; }\n[data-theme="dark"] { --bg: #111; }\n');
      const set = discoverTokens(dir);
      expect(set.files).toEqual(["a/dark.tokens.css", "tokens.css"]);
      // The first file to set a theme wins it.
      expect(set.tokens).toEqual([{ name: "--bg", value: "#fff", themes: { dark: "#000", ocean: "navy" }, file: "tokens.css" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("discoverComponents", () => {
  it("lists capitalised exports under src/components, ignoring tests and hooks", () => {
    expect(discoverComponents(root)).toEqual([
      { name: "Field", file: "src/components/forms/Field.tsx", line: 1 },
      { name: "Pill", file: "src/components/Pill.tsx", line: 1 },
    ]);
  });

  it("honours config.components", () => {
    expect(discoverComponents(root, { components: ["src/billing"] }).map((c) => c.name)).toEqual(["Table", "Footer"]);
  });
});

describe("loadConfig", () => {
  it("returns {} without a config file and validates one", () => {
    expect(loadConfig(root)).toEqual({});
    const dir = mkdtempSync(path.join(tmpdir(), "inspa-cfg-"));
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ tokens: "x" }));
    expect(() => loadConfig(dir)).toThrow(/tokens/);
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ contextLines: 3, components: ["ui"] }));
    expect(loadConfig(dir)).toEqual({ contextLines: 3, components: ["ui"] });
    // wireframeKit (#649): true or false, nothing else.
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ wireframeKit: true }));
    expect(loadConfig(dir)).toEqual({ wireframeKit: true });
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ wireframeKit: false }));
    expect(loadConfig(dir)).toEqual({ wireframeKit: false });
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ wireframeKit: "yes" }));
    expect(() => loadConfig(dir)).toThrow(/wireframeKit/);
    // signInRoutes (FR-8, #442): an array of paths, nothing else.
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ signInRoutes: ["/account/enter"] }));
    expect(loadConfig(dir)).toEqual({ signInRoutes: ["/account/enter"] });
    writeFileSync(path.join(dir, "inspa.config.json"), JSON.stringify({ signInRoutes: "/account/enter" }));
    expect(() => loadConfig(dir)).toThrow(/signInRoutes/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("findEnclosingComponent", () => {
  const lines = TABLE.split("\n");
  it("finds the component around a line, ignoring braces in strings", () => {
    expect(findEnclosingComponent(lines, 18)).toEqual({ name: "Table", startLine: 11, endLine: 25 });
  });
  it("returns undefined outside any component", () => {
    expect(findEnclosingComponent(lines, 3)).toBeUndefined();
  });
  it("handles one-line arrow components", () => {
    expect(findEnclosingComponent(lines, 27)?.name).toBe("Footer");
  });
});

describe("buildContext", () => {
  it("returns location, surrounding source, component source, tokens and components", () => {
    const ctx = buildContext({
      root,
      src: "src/billing/Table.tsx:19:17",
      component: "Pill",
      props: { tone: "ok" },
      contextLines: 2,
    });
    expect(ctx.file).toBe("src/billing/Table.tsx");
    expect(ctx.line).toBe(19);
    expect(ctx.column).toBe(17);
    expect(ctx.component).toBe("Pill");
    expect(ctx.props).toEqual({ tone: "ok" });
    expect(ctx.surroundingSource.split("\n")).toEqual([
      " 17 |           <tr key={r}>",
      " 18 |             <td>{helper(r)}</td>",
      '>19 |             <td><Pill tone="ok" /></td>',
      " 20 |           </tr>",
      " 21 |         ))}",
    ]);
    // `Pill` is the rendered component, not a declaration in this file: falls back to the enclosing one.
    expect(ctx.componentSource).toMatchObject({ name: "Table", startLine: 11, endLine: 25 });
    expect(ctx.componentSource?.source).toContain("export function Table");
    expect(ctx.tokens.tokens.length).toBeGreaterThan(0);
    expect(ctx.designSystem.components.map((c) => c.name)).toEqual(["Field", "Pill"]);
  });

  it("errors clearly on missing files and out-of-range lines", () => {
    expect(() => buildContext({ root, src: "src/missing.tsx:1" })).toThrow(/not found/);
    expect(() => buildContext({ root, src: "src/billing/Table.tsx:999" })).toThrow(/past the end/);
  });

  it("works on the invoices demo", () => {
    const ctx = buildContext({ root: demoRoot, src: "src/billing/InvoiceTable.tsx:30:13", component: "InvoiceTable" });
    expect(ctx.componentSource?.name).toBe("InvoiceTable");
    expect(ctx.tokens.files).toContain("src/tokens.css");
    expect(ctx.tokens.tokens.find((t) => t.name === "--color-accent")?.value).toBe("#2b59ff");
    expect(ctx.designSystem.components.map((c) => c.name).sort()).toEqual([
      "Button",
      "Card",
      "DownloadIcon",
      "HelpIcon",
      "InfoIcon",
      "StateMessage",
      "StatusPill",
    ]);
  });
});

describe("renderPrompt", () => {
  it("renders the agent instructions (snapshot)", () => {
    const ctx = buildContext({
      root,
      src: "src/billing/Table.tsx:19:17",
      component: "Table",
      props: { rows: ["a"] },
      contextLines: 1,
    });
    expect(renderPrompt(ctx, "  Make the pill say PAID  ")).toMatchSnapshot();
  });

  it("says so when there are no tokens or components", () => {
    const text = renderPrompt(
      { file: "a.tsx", line: 1, surroundingSource: ">1 | x", surroundingStartLine: 1, tokens: { files: [], tokens: [] }, designSystem: { components: [] } },
      "hi",
    );
    expect(text).toContain("No token files found.");
    expect(text).toContain("No shared components found.");
    expect(text).toContain("Don't touch unrelated files");
  });
});

describe("toEditContext", () => {
  it("maps to the agent adapter's EditContext with verbatim source", () => {
    const ctx = buildContext({ root, src: "src/billing/Table.tsx:19:17", component: "Table", contextLines: 1 });
    const ec = toEditContext(ctx);
    expect(ec.target).toEqual({ file: "src/billing/Table.tsx", line: 19, column: 17, component: "Table" });
    expect(ec.surroundingStartLine).toBe(18);
    expect(ec.surroundingSource).toBe(TABLE.split("\n").slice(17, 20).join("\n"));
    expect(ec.tokens?.[0]).toMatchObject({ name: "--brand", value: "hotpink" });
  });
});

describe("prompt @ mentions (#424)", () => {
  const tokens = [
    { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
    { name: "--space-2", value: "8px", file: "src/tokens.css" },
  ];
  const comps = [{ name: "Pill", file: "src/components/Pill.tsx", line: 1 }];

  it("resolves @token and @Component names, deduped, ignoring unknown names and emails", () => {
    expect(extractMentions("make it @color-accent, use @Pill and @--color-accent. mail a@Pill @nope", tokens, comps)).toEqual({
      tokens: [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" }],
      components: [{ name: "Pill", file: "src/components/Pill.tsx", line: 1 }],
    });
  });

  it("ignores a trailing full stop or dash and returns undefined without mentions", () => {
    expect(extractMentions("pad with @space-2.", tokens, comps)?.tokens.map((t) => t.name)).toEqual(["--space-2"]);
    expect(extractMentions("no mentions here", tokens, comps)).toBeUndefined();
    expect(extractMentions("@unknown", tokens, comps)).toBeUndefined();
  });

  it("buildContext lists the mentions; toEditContext and renderPrompt carry them", () => {
    const ctx = buildContext({ root, src: "src/billing/Table.tsx:19:17", contextLines: 1, prompt: "make it @brand like @Pill" });
    expect(ctx.mentions).toEqual({
      tokens: [{ name: "--brand", value: "hotpink", file: "src/styles/brand.tokens.css" }],
      components: [{ name: "Pill", file: "src/components/Pill.tsx", line: 1 }],
    });
    expect(toEditContext(ctx).mentions).toEqual(ctx.mentions);
    const text = renderPrompt(ctx, "make it @brand like @Pill");
    expect(text).toContain("## Mentioned in the request");
    expect(text).toContain("- token --brand: hotpink (src/styles/brand.tokens.css)");
    expect(text).toContain("- component <Pill> src/components/Pill.tsx:1");
    expect(buildContext({ root, src: "src/billing/Table.tsx:19:17", contextLines: 1, prompt: "no refs" }).mentions).toBeUndefined();
  });
});

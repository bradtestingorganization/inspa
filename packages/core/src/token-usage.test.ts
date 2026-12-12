/** TK-3 (#1608): where each token is used, for Tailwind v4 `@theme`, CSS variables (with dark mode) and token JSON. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TokenUsageCountsSchema, TokenUsageSchema } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { clearTokenUsageCache, tokenUsage, tokenUsageCounts, tokenUsageFileReads } from "./token-usage.js";

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-token-usage-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    clearTokenUsageCache(d);
    rmSync(d, { recursive: true, force: true });
  }
});

const routerApp = (pages: Array<[string, string, string]>) =>
  [
    `import { BrowserRouter, Routes, Route } from "react-router-dom";`,
    ...pages.map(([, name, file]) => `import { ${name} } from "${file}";`),
    `export function App() {`,
    `  return (<BrowserRouter><Routes>`,
    ...pages.map(([route, name]) => `    <Route path="${route}" element={<${name} />} />`),
    `  </Routes></BrowserRouter>);`,
    `}`,
  ].join("\n");

describe("Tailwind v4 @theme (TK fixture: tokens-tailwind4)", () => {
  const files = {
    "package.json": `{"name":"tw4","dependencies":{"react-router-dom":"7.0.0"}}`,
    "src/app.css": [
      `@import "tailwindcss";`,
      `@theme {`,
      `  --color-accent: #2b59ff;`,
      `  --color-ink: #0e0f12;`,
      `  --color-unused: #ff00ff;`,
      `  --spacing: 0.25rem;`,
      `  --radius-lg: 12px;`,
      `}`,
      `.card { @apply rounded-lg; border-color: var(--color-ink); }`,
    ].join("\n"),
    "src/App.tsx": routerApp([
      ["/", "Home", "./pages/Home"],
      ["/settings", "Settings", "./pages/Settings"],
    ]),
    "src/pages/Home.tsx": [
      `import { Button } from "../components/Button";`,
      `export function Home() {`,
      `  return <main className="p-4 text-ink"><Button /></main>;`,
      `}`,
    ].join("\n"),
    "src/pages/Settings.tsx": [
      `import { Button } from "../components/Button";`,
      `export function Settings() {`,
      `  return <section className="dark:hover:bg-accent/50 px-2"><Button /></section>;`,
      `}`,
    ].join("\n"),
    "src/components/Button.tsx": [
      `export function Button() {`,
      `  return (`,
      `    <button className="bg-accent text-white rounded-lg">Save</button>`,
      `  );`,
      `}`,
      `export const Ring = () => <span className="ring-(--color-accent) border-[var(--color-ink)]" />;`,
    ].join("\n"),
  };

  it("indexes generated utilities, arbitrary values and var(), with components and routes", () => {
    const root = project(files);
    const accent = tokenUsage(root, "--color-accent");
    expect(TokenUsageSchema.parse(accent)).toEqual(accent);
    expect(accent.total).toBe(3);
    expect(accent.uses).toEqual([
      { file: "src/components/Button.tsx", line: 3, component: "Button", route: ["/", "/settings"] },
      { file: "src/components/Button.tsx", line: 6, component: "Ring", route: ["/", "/settings"] },
      { file: "src/pages/Settings.tsx", line: 3, component: "Settings", route: ["/settings"] },
    ]);
    // `p-4` and `px-2` are `--spacing` steps; `rounded-lg` in a class and in `@apply`.
    expect(tokenUsage(root, "--spacing").uses.map((u) => `${u.file}:${u.line}`)).toEqual(["src/pages/Home.tsx:3", "src/pages/Settings.tsx:3"]);
    expect(tokenUsage(root, "--radius-lg").uses.map((u) => `${u.file}:${u.line}`)).toEqual(["src/app.css:9", "src/components/Button.tsx:3"]);
    const ink = tokenUsage(root, "--color-ink").uses.map((u) => `${u.file}:${u.line}`);
    expect(ink).toEqual(["src/app.css:9", "src/components/Button.tsx:6", "src/pages/Home.tsx:3"]);
  });

  it("lists every token with its count, unused ones at 0", () => {
    const root = project(files);
    const counts = TokenUsageCountsSchema.parse(tokenUsageCounts(root));
    const by = Object.fromEntries(counts.tokens.map((t) => [t.token, t.count]));
    expect(by).toMatchObject({ "--color-accent": 3, "--color-ink": 3, "--spacing": 2, "--radius-lg": 2, "--color-unused": 0 });
  });
});

describe("CSS variables with dark mode (TK fixture: tokens-cssvars)", () => {
  const files = {
    "src/tokens.css": [
      `:root { --brand: #2b59ff; --brand-hover: #1f47e0; --surface: #fff; --orphan: 1px; }`,
      `[data-theme="dark"] { --brand: #8aa4ff; --surface: #111; }`,
      `@media (prefers-color-scheme: dark) { :root { --brand-hover: var(--brand); } }`,
    ].join("\n"),
    "src/main.tsx": [`import "./tokens.css";`, `import { Card } from "./Card";`, `export const root = <Card />;`].join("\n"),
    "src/Card.tsx": [`import "./Card.css";`, `export function Card() {`, `  return <div style={{ color: "var(--brand)" }}>Hi</div>;`, `}`].join("\n"),
    "src/Card.css": [
      `/* var(--brand) in a comment is not a use */`,
      `.card { background: var(--surface); }`,
      `.card:hover { color: var(--brand-hover, var(--brand)); }`,
    ].join("\n"),
  };

  it("counts var() uses (declarations and comments are not uses) and maps a stylesheet to the component importing it", () => {
    const root = project(files);
    const brand = tokenUsage(root, "--brand");
    expect(brand.uses).toEqual([
      { file: "src/Card.css", line: 3, component: "Card" },
      { file: "src/Card.tsx", line: 3, component: "Card" },
      // The dark-mode alias `--brand-hover: var(--brand)` uses it too.
      { file: "src/tokens.css", line: 3 },
    ]);
    const by = Object.fromEntries(tokenUsageCounts(root).tokens.map((t) => [t.token, t.count]));
    expect(by).toMatchObject({ "--brand": 3, "--brand-hover": 1, "--surface": 1, "--orphan": 0 });
  });

  it("re-reads only a changed file (incremental) and sees the change", () => {
    const root = project(files);
    expect(tokenUsage(root, "--orphan").total).toBe(0);
    const cold = tokenUsageFileReads(root);
    expect(cold).toBe(4);
    tokenUsageCounts(root);
    expect(tokenUsageFileReads(root)).toBe(cold);
    const card = path.join(root, "src/Card.css");
    writeFileSync(card, `.card { background: var(--surface); padding: var(--orphan); }\n`);
    const later = new Date(Date.now() + 5000);
    utimesSync(card, later, later);
    expect(tokenUsage(root, "--orphan").uses).toEqual([{ file: "src/Card.css", line: 1, component: "Card" }]);
    expect(tokenUsage(root, "--brand").total).toBe(2);
    expect(tokenUsageFileReads(root)).toBe(cold + 1);
  });
});

describe("token JSON (TK fixture: tokens-json)", () => {
  it("indexes reads of imported token JSON keys, flat and nested", () => {
    const root = project({
      "tokens.json": JSON.stringify({ color: { accent: { $value: "#2b59ff" }, ink: { $value: "#000" } }, "space-2": "8px", "space-9": "96px" }),
      "src/theme.ts": [
        `import tokens from "../tokens.json";`,
        `export const accent = tokens.color.accent.$value;`,
        `export const gap = tokens["space-2"];`,
        `export const Ink = () => tokens.color?.ink;`,
      ].join("\n"),
    });
    expect(tokenUsage(root, "--color-accent").uses).toEqual([{ file: "src/theme.ts", line: 2 }]);
    expect(tokenUsage(root, "--space-2").uses).toEqual([{ file: "src/theme.ts", line: 3 }]);
    expect(tokenUsage(root, "--color-ink").uses).toEqual([{ file: "src/theme.ts", line: 4, component: "Ink" }]);
    const by = Object.fromEntries(tokenUsageCounts(root).tokens.map((t) => [t.token, t.count]));
    expect(by["--space-9"]).toBe(0);
  });
});

describe("on Ledgerly", () => {
  const ledgerly = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../examples/ledgerly");

  it("--color-accent's uses match a grep of the repo, and a cold index is under 300 ms", () => {
    clearTokenUsageCache(ledgerly);
    const t0 = performance.now();
    const counts = tokenUsageCounts(ledgerly);
    const cold = performance.now() - t0;
    const accent = tokenUsage(ledgerly, "--color-accent");
    // grep: every non-test source line outside node_modules/dist that reads var(--color-accent).
    const out = execFileSync("grep", ["-rnF", "--exclude-dir=node_modules", "--exclude-dir=dist", "var(--color-accent)", "src"], {
      cwd: ledgerly,
      encoding: "utf8",
    });
    const grep = out
      .split("\n")
      .filter(Boolean)
      .map((l) => /^([^:]+):(\d+):/.exec(l)!)
      .filter((m) => !/\.(test|spec)\.[^.]+$/.test(m[1]!))
      .map((m) => `${m[1]}:${m[2]}`)
      .sort();
    expect(grep.length).toBeGreaterThan(0);
    expect(accent.uses.map((u) => `${u.file}:${u.line}`).sort()).toEqual(grep);
    expect(accent.total).toBe(grep.length);
    expect(counts.tokens.find((t) => t.token === "--color-accent")?.count).toBe(grep.length);
    // Every use is in a component's stylesheet. Ledgerly's router is links-only, so SR-1 resolves no page and uses carry
    // no route there (the Tailwind fixture above covers routes).
    expect(accent.uses.every((u) => !!u.component)).toBe(true);
    console.log(`[TK-3 perf] Ledgerly cold index ${cold.toFixed(1)} ms; warm ${counts.ms ?? 0} ms (counts call)`);
    expect(cold).toBeLessThan(300);
  });
});

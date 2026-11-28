import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { breakpointFileParses, clearBreakpointCache, discoverBreakpoints } from "./breakpoints.js";
import { clearTokenCache, discoverTokens, tokenFileParses } from "./context.js";
import { writeToken } from "./tokens-write.js";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempApp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "inspa-tokens-cache-"));
  dirs.push(d);
  return d;
}

function write(root: string, rel: string, text: string): void {
  const f = path.join(root, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
}

/** Bump a file's mtime without relying on the clock having ticked. */
function touch(file: string, text?: string): void {
  if (text !== undefined) writeFileSync(file, text);
  const t = new Date(Date.now() + 5_000);
  utimesSync(file, t, t);
}

/** A token stylesheet with a light and a dark block, `n` tokens each, plus a media query. */
function tokenCss(i: number, n: number): string {
  const decls = (v: string) => Array.from({ length: n }, (_, k) => `  --t${i}-${k}: ${v}${k};`).join("\n");
  return `/* generated ${i} */
:root {
${decls("#a0a")}
}
[data-theme="dark"] {
${decls("#0a0")}
}
@media (max-width: ${600 + i}px) {
  .c${i} { padding: 4px; }
}
`;
}

/** ~200 CSS files: 200 `*.tokens.css` spread over folders, plus a few plain stylesheets. */
function generateApp(files = 200, tokensPerFile = 400): string {
  const root = tempApp();
  for (let i = 0; i < files; i++) write(root, `src/theme/g${i % 10}/t${i}.tokens.css`, tokenCss(i, tokensPerFile));
  return root;
}

function time<T>(fn: () => T): { ms: number; value: T } {
  const t0 = performance.now();
  const value = fn();
  return { ms: performance.now() - t0, value };
}

/**
 * Cold (cache cleared) vs warm (best of 5) speedup. Wall-clock ratios are load-sensitive
 * on a shared CI machine, so this re-measures up to 3 times and returns the best ratio;
 * the hard guarantee (no file parses on a warm call) is asserted on parse counts.
 */
function speedup(clear: () => void, run: () => unknown): number {
  let best = 0;
  for (let attempt = 0; attempt < 3 && best < 5; attempt++) {
    clear();
    const cold = time(run).ms;
    let warm = Infinity;
    for (let r = 0; r < 5; r++) warm = Math.min(warm, time(run).ms);
    process.stderr.write(`[#961] cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(1)} ms (${(cold / warm).toFixed(1)}x)\n`);
    best = Math.max(best, cold / warm);
  }
  return best;
}

describe("token discovery cache (#961)", () => {
  it("serves a repeat call from cache (no file parses), at least 5x faster, with an identical result", () => {
    const root = generateApp();
    clearTokenCache(root);
    const first = discoverTokens(root);
    expect(first.files).toHaveLength(200);
    expect(tokenFileParses(root)).toBe(200);
    for (let r = 0; r < 5; r++) expect(discoverTokens(root)).toEqual(first);
    expect(tokenFileParses(root)).toBe(200);
    expect(speedup(() => clearTokenCache(root), () => discoverTokens(root))).toBeGreaterThanOrEqual(5);
  });

  it("re-parses only a changed file, and sees added and removed files", () => {
    const root = generateApp(20, 5);
    clearTokenCache(root);
    const before = discoverTokens(root);
    expect(before.tokens.find((t) => t.name === "--t3-0")?.value).toBe("#a0a0");

    const changed = path.join(root, "src/theme/g3/t3.tokens.css");
    touch(changed, tokenCss(3, 5).replace("--t3-0: #a0a0;", "--t3-0: #123456;"));
    const after = discoverTokens(root);
    expect(tokenFileParses(root)).toBe(21);
    expect(after.tokens.find((t) => t.name === "--t3-0")?.value).toBe("#123456");

    write(root, "src/extra.tokens.css", ":root { --added: 1px; }\n");
    expect(discoverTokens(root).tokens.some((t) => t.name === "--added")).toBe(true);
    expect(tokenFileParses(root)).toBe(22);

    unlinkSync(changed);
    const removed = discoverTokens(root);
    expect(removed.files).not.toContain("src/theme/g3/t3.tokens.css");
    expect(removed.tokens.some((t) => t.name === "--t3-0")).toBe(false);
  });

  it("returns fresh objects: mutating a result does not corrupt the cache", () => {
    const root = generateApp(3, 3);
    clearTokenCache(root);
    const a = discoverTokens(root);
    a.tokens[0]!.value = "mutated";
    expect(discoverTokens(root).tokens[0]!.value).toBe("#a0a0");
  });

  it("honours config.tokens, and still reports a missing configured file", () => {
    const root = generateApp(3, 3);
    clearTokenCache(root);
    const only = discoverTokens(root, { tokens: ["src/theme/g1/t1.tokens.css"] });
    expect(only.files).toEqual(["src/theme/g1/t1.tokens.css"]);
    expect(discoverTokens(root).files).toHaveLength(3);
    expect(() => discoverTokens(root, { tokens: ["nope.tokens.css"] })).toThrow(/Token file not found: nope\.tokens\.css/);
  });

  it("caches Tailwind v4 detection and @theme parses, and sees a stylesheet become Tailwind", () => {
    const root = tempApp();
    write(root, "src/app.css", '@import "tailwindcss";\n@theme {\n  --color-brand: #f00;\n}\n');
    write(root, "src/plain.css", ".a { color: red; }\n");
    clearTokenCache(root);
    const first = discoverTokens(root);
    expect(first.files).toEqual(["src/app.css"]);
    expect(first.tokens.find((t) => t.name === "--color-brand")?.value).toBe("#f00");
    expect(tokenFileParses(root)).toBe(1);
    expect(discoverTokens(root)).toEqual(first);
    expect(tokenFileParses(root)).toBe(1);

    touch(path.join(root, "src/plain.css"), "@theme {\n  --spacing-x: 3px;\n}\n");
    const next = discoverTokens(root);
    expect(next.files).toEqual(["src/app.css", "src/plain.css"]);
    expect(next.tokens.find((t) => t.name === "--spacing-x")?.value).toBe("3px");
    expect(tokenFileParses(root)).toBe(2);
  });

  it("sees a write made by tokens-write.ts on the next call", async () => {
    const root = tempApp();
    write(root, "src/tokens.css", ":root {\n  --color-accent: #2b59ff;\n}\n");
    clearTokenCache(root);
    expect(discoverTokens(root).tokens.map((t) => t.name)).toEqual(["--color-accent"]);
    await writeToken(root, { name: "--color-brand", value: "#ff0000" });
    const next = discoverTokens(root);
    expect(next.tokens.find((t) => t.name === "--color-brand")?.value).toBe("#ff0000");
    expect(tokenFileParses(root)).toBe(2);
  });
});

/** A component stylesheet: `rules` rules, every tenth wrapped in a media query. */
function componentCss(i: number, rules: number): string {
  const out: string[] = [];
  for (let k = 0; k < rules; k++) {
    const rule = `.c${i}-${k} { padding: ${k % 16}px; color: var(--t${i}-${k % 40}); border-radius: 4px; }`;
    out.push(k % 10 ? rule : `@media (max-width: ${600 + i}px) {\n  ${rule}\n}`);
  }
  return out.join("\n") + "\n";
}

describe("breakpoint discovery cache (#961)", () => {
  it("serves a repeat call from cache and picks up a changed stylesheet", () => {
    const root = tempApp();
    for (let i = 0; i < 200; i++) write(root, `src/features/f${i % 10}/c${i}.css`, componentCss(i, 400));
    clearBreakpointCache(root);
    const first = discoverBreakpoints(root);
    expect(first).toHaveLength(200);
    expect(breakpointFileParses(root)).toBe(200);
    for (let r = 0; r < 5; r++) expect(discoverBreakpoints(root)).toEqual(first);
    expect(breakpointFileParses(root)).toBe(200);
    expect(speedup(() => clearBreakpointCache(root), () => discoverBreakpoints(root))).toBeGreaterThanOrEqual(5);
    clearBreakpointCache(root);
    discoverBreakpoints(root);

    const f = path.join(root, "src/features/f0/c0.css");
    touch(f, componentCss(0, 400).replaceAll("max-width: 600px", "max-width: 333px"));
    const after = discoverBreakpoints(root);
    expect(breakpointFileParses(root)).toBe(201);
    expect(after.some((b) => b.width === 333)).toBe(true);
    expect(after.some((b) => b.width === 600)).toBe(false);
  });
});

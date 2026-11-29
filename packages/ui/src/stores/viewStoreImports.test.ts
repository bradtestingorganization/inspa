import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The view store stands alone (#15, for `@inspa/editor`, #312): everything `viewStore.tsx` imports, followed through
 * every relative import, stays inside `stores/`, and the only packages it reaches are React and Zustand. A separate
 * package compiles this source as it is, so one import of an editor module (a panel, the workspace, the canvas
 * model) would drag in the old shell and the path aliases only `packages/ui` has.
 */
const STORES = dirname(fileURLToPath(import.meta.url));
const ALLOWED_PACKAGES = /^(react|react\/jsx-runtime|zustand|zustand\/vanilla)$/;

/** Every module specifier in `source` (comments left out): imports and re-exports, type-only included, and dynamic imports. */
function specifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  const patterns = [/\b(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']/g, /\bimport\s*["']([^"']+)["']/g, /\bimport\(\s*["']([^"']+)["']\s*\)/g];
  for (const re of patterns) for (const m of code.matchAll(re)) out.push(m[1]!);
  return out;
}

/** The file a relative specifier names: `./x.js` is `./x.ts` or `./x.tsx` in source. */
function resolveRelative(from: string, spec: string): string {
  const base = resolve(dirname(from), spec);
  const stem = base.replace(/\.(js|jsx|ts|tsx)$/, "");
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`]) {
    if (existsSync(candidate) && !candidate.endsWith("/")) return candidate;
  }
  return base;
}

/**
 * What `entry` reaches: the files it pulls in and the packages they name. A file outside `stores/` is recorded and not
 * read further: one is already too many.
 */
function reach(entry: string): { files: string[]; packages: string[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (relative(STORES, file).startsWith("..")) continue;
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      if (spec.startsWith(".")) queue.push(resolveRelative(file, spec));
      else packages.add(spec);
    }
  }
  return { files: [...files], packages: [...packages] };
}

describe("the view store's imports", () => {
  const { files, packages } = reach(resolve(STORES, "viewStore.tsx"));

  it("stay inside stores/", () => {
    const outside = files.filter((f) => relative(STORES, f).startsWith("..")).map((f) => relative(STORES, f));
    expect(outside).toEqual([]);
  });

  it("name no package but React and Zustand", () => {
    expect(packages.filter((p) => !ALLOWED_PACKAGES.test(p))).toEqual([]);
  });

  it("are read from source, so the walk sees what viewStore.tsx imports", () => {
    expect(files.length).toBeGreaterThan(1);
    expect(packages).toEqual(expect.arrayContaining(["react", "zustand"]));
  });
});

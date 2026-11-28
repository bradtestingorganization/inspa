import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Windows and macOS file systems are case-insensitive (#279). Paths that differ only in
// casing are one file there, and TypeScript resolves `./Inspector.js` to `inspector.ts`
// when both `Inspector.tsx` and `inspector.ts` exist. Linux doesn't notice, so this test
// keeps engineers on Linux from reintroducing either problem anywhere under product/.
const product = fileURLToPath(new URL("../../../", import.meta.url));

const IGNORED_DIRS = new Set(["node_modules", "dist", ".git", ".inspa", "test-results", "playwright-report", "blob-report"]);

/** Every file under product/ (tracked plus untracked-but-not-ignored), relative, with `/`. */
function productFiles(): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "."], {
      cwd: product,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean);
  } catch {
    // Not a git checkout (e.g. an exported tarball): walk the tree instead.
    const files: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
          if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith(".e2e-")) walk(join(dir, e.name), rel + e.name + "/");
        } else files.push(rel + e.name);
      }
    };
    walk(product, "");
    return files;
  }
}

/** Files TypeScript/Node resolve from an extensionless or `.js` import specifier. */
const MODULE_EXT = /\.(?:d\.)?(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Groups of keys that are equal ignoring case but spelled differently. */
function caseCollisions(keys: Iterable<string>): string[][] {
  const byLower = new Map<string, Set<string>>();
  for (const k of keys) {
    const lower = k.toLowerCase();
    const set = byLower.get(lower) ?? new Set<string>();
    set.add(k);
    byLower.set(lower, set);
  }
  return [...byLower.values()].filter((s) => s.size > 1).map((s) => [...s].sort());
}

/** Paths (and their parent directories) that are the same path on a case-insensitive file system. */
function pathCollisions(files: string[]): string[][] {
  const paths = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("/"));
  }
  return caseCollisions(paths);
}

/** Module files whose import specifier (path without extension) differs only in casing. */
function moduleCollisions(files: string[]): string[][] {
  const byStem = new Map<string, string[]>();
  for (const f of files.filter((f) => MODULE_EXT.test(f))) {
    const stem = f.replace(MODULE_EXT, "");
    byStem.set(stem, [...(byStem.get(stem) ?? []), f]);
  }
  return caseCollisions(byStem.keys()).map((stems) => stems.flatMap((s) => byStem.get(s)!).sort());
}

describe("case-insensitive file systems (#279)", () => {
  it("detects the collisions it guards against", () => {
    expect(pathCollisions(["a/Foo.ts", "a/foo.ts", "b/x.ts"])).toEqual([["a/Foo.ts", "a/foo.ts"]]);
    expect(pathCollisions(["Src/a.ts", "src/b.ts"])).toEqual([["Src", "src"]]);
    expect(moduleCollisions(["ui/Inspector.tsx", "ui/inspector.ts"])).toEqual([["ui/Inspector.tsx", "ui/inspector.ts"]]);
    // Same stem, same casing (a component and its stylesheet), or non-module files: fine.
    expect(moduleCollisions(["ui/Board.tsx", "ui/board.css", "ui/Button.tsx", "ui/Button.css"])).toEqual([]);
    expect(moduleCollisions(["ui/inspectorModel.ts", "ui/Inspector.tsx", "ui/inspectorModel.test.ts"])).toEqual([]);
  });

  const files = productFiles();

  it("finds the product's files", () => {
    expect(files).toContain("package.json");
    expect(files).toContain("packages/core/test/case-collisions.test.ts");
  });

  it("has no two paths under product/ that differ only in casing", () => {
    expect(pathCollisions(files)).toEqual([]);
  });

  it("has no two modules under product/ whose import paths differ only in casing", () => {
    expect(moduleCollisions(files)).toEqual([]);
  });
});

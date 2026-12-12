import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Next finds its own runtime files with path patterns that are not anchored to the `next` package
 * (`babelIncludeRegexes` in next/dist/build/webpack-config.js, `nextDistPath` in
 * next/dist/build/swc/options.js). A file of ours at `node_modules/@inspa/next/dist/client.js` matched
 * `next/dist/client`: Next 14 compiled it to CommonJS inside an ES module and the browser threw
 * `exports is not defined` (#1613). No published file may match them.
 */
const NEXT_INTERNAL_PATHS = [/next[\\/]dist[\\/](esm[\\/])?shared[\\/]lib/, /next[\\/]dist[\\/](esm[\\/])?client/, /next[\\/]dist[\\/](esm[\\/])?pages/];

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  exports: Record<string, string | Record<string, string>>;
};

function installedPath(file: string): string {
  return `/app/node_modules/${pkg.name}/${file.replace(/^\.\//, "")}`;
}

function sourceFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(`${dir}/${entry.name}`, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

describe("@inspa/next published paths", () => {
  it("the patterns do catch the path that broke Next 14", () => {
    expect(NEXT_INTERNAL_PATHS.some((re) => re.test(installedPath("dist/client.js")))).toBe(true);
  });

  it("no export target looks like one of Next's own runtime files", () => {
    const targets = Object.values(pkg.exports).flatMap((target) => (typeof target === "string" ? [target] : Object.values(target)));
    expect(targets).toContain("./dist/overlay-client.js");
    for (const target of targets) {
      for (const re of NEXT_INTERNAL_PATHS) expect(installedPath(target), `${target} matches ${re}`).not.toMatch(re);
    }
  });

  it("no source file compiles to such a path, and every export target has a source file", () => {
    const sources = sourceFiles(`${pkgDir}/src`).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
    const built = sources.map((file) => `dist/${file.replace(/\.tsx?$/, ".js")}`);
    for (const file of built) {
      for (const re of NEXT_INTERNAL_PATHS) expect(installedPath(file), `${file} matches ${re}`).not.toMatch(re);
    }
    for (const target of Object.values(pkg.exports)) {
      if (typeof target === "string") continue;
      expect(built).toContain(target.import!.replace(/^\.\//, ""));
    }
  });

  it("the browser entry imports nothing but the overlay, so a linked install cannot resolve a second React (#1613)", () => {
    const specifiersOf = (file: string) =>
      [
        ...readFileSync(`${pkgDir}/src/${file}`, "utf8").matchAll(
          /^\s*import\s[^;]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/gm,
        ),
      ].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]);
    // Its own modules beside it are fine as long as they import nothing either (./fast-refresh.ts, #950).
    expect(specifiersOf("overlay-client.ts")).toEqual(["./fast-refresh.js", "@inspa/vite-plugin/overlay"]);
    expect(specifiersOf("fast-refresh.ts")).toEqual([]);
  });

  it('the built browser entry stays an ES module with its "use client" directive (when built)', () => {
    const file = `${pkgDir}/dist/overlay-client.js`;
    if (!existsSync(file)) return;
    const code = readFileSync(file, "utf8");
    expect(code.startsWith('"use client";')).toBe(true);
    expect(code).toMatch(/^export const InspaScript/m);
    expect(code).not.toMatch(/\bexports\.|\brequire\(/);
  });
});

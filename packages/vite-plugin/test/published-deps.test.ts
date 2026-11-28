// The published package can be installed and type-checked on its own (#51): every package its built code or its
// `.d.ts` files import is one npm installs with it (`dependencies` or `peerDependencies`), and every workspace
// package among them is publishable at the version asked for. `src/` is what tsc emits `dist/` from (tests
// excluded, as in tsconfig.json), and a type-only import stays in the `.d.ts`, so it counts the same.
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  publishConfig?: { access?: string };
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(pkgDir, "..");
const read = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
const manifest = read(pkgDir);

/** The source files tsc builds into `dist/`: `src/**\/*.ts` without tests (tsconfig.json's `exclude`). */
function builtSources(dir = join(pkgDir, "src")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : builtSources(full);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [full] : [];
  });
}

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
const packageName = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
const builtin = new Set(builtinModules);

/** Every package the built files name, with one file that names it. */
function importedPackages(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of builtSources()) {
    const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
    for (const { fileName } of importedFiles) {
      if (fileName.startsWith(".") || fileName.startsWith("/") || fileName.startsWith("node:") || builtin.has(fileName)) continue;
      const name = packageName(fileName);
      if (!found.has(name)) found.set(name, relative(pkgDir, file));
    }
  }
  return found;
}

function workspacePackages(): Map<string, Manifest> {
  const out = new Map<string, Manifest>();
  for (const e of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    try {
      const m = read(join(packagesDir, e.name));
      out.set(m.name, m);
    } catch {
      /* not a package */
    }
  }
  return out;
}

describe("@inspa/vite-plugin as published", () => {
  it("installs every package its code and types import", () => {
    const installed = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
    const imported = importedPackages();
    // The scan sees the imports it must: the plugin's own runtime ones and the overlay's (#140; the protocol's are the
    // overlay's now, test/published-deps.test.ts there).
    expect([...imported.keys()]).toEqual(expect.arrayContaining(["@babel/parser", "magic-string", "vite", "@inspa/overlay"]));
    const missing = [...imported].filter(([name]) => !installed.has(name)).map(([name, file]) => `${name} (imported by ${file})`);
    expect(missing).toEqual([]);
  });

  it("depends only on workspace packages that are published at the version it asks for", () => {
    const workspace = workspacePackages();
    const deps = Object.entries(manifest.dependencies ?? {}).filter(([name]) => workspace.has(name));
    expect(deps.map(([name]) => name)).toContain("@inspa/protocol");
    for (const [name, spec] of deps) {
      const dep = workspace.get(name)!;
      expect({ name, private: dep.private ?? false, access: dep.publishConfig?.access, version: dep.version }).toEqual({
        name,
        private: false,
        access: "public",
        version: spec,
      });
    }
  });
});

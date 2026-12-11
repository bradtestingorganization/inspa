import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUNDLE_DISTS, clearBundleDists } from "./clear-bundle-dist.mjs";

const root = join(import.meta.dirname, "..");
const temps = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

describe("clearBundleDists (#1046)", () => {
  it("removes a bundle dist/ with a stale hashed bundle in it, and leaves the package and other dist/ folders alone", () => {
    const tmp = mkdtempSync(join(tmpdir(), "inspa-clear-dist-"));
    temps.push(tmp);
    mkdirSync(join(tmp, "packages/ui/dist/assets"), { recursive: true });
    writeFileSync(join(tmp, "packages/ui/dist/assets/index-OLD.js"), "stale");
    writeFileSync(join(tmp, "packages/ui/package.json"), "{}");
    mkdirSync(join(tmp, "packages/core/dist"), { recursive: true });
    writeFileSync(join(tmp, "packages/core/dist/index.js"), "kept");

    expect(clearBundleDists(tmp)).toEqual(BUNDLE_DISTS);
    expect(existsSync(join(tmp, "packages/ui/dist"))).toBe(false);
    expect(existsSync(join(tmp, "packages/ui/package.json"))).toBe(true);
    expect(readFileSync(join(tmp, "packages/core/dist/index.js"), "utf8")).toBe("kept");
  });

  it("is fine when the folder is already gone", () => {
    const tmp = mkdtempSync(join(tmpdir(), "inspa-clear-dist-"));
    temps.push(tmp);
    expect(() => clearBundleDists(tmp)).not.toThrow();
  });

  it("lists exactly the workspaces whose build runs vite build (content-hashed names)", () => {
    const patterns = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).workspaces;
    const dirs = patterns.flatMap((pattern) => {
      const parent = pattern.replace(/\/\*$/, "");
      if (!existsSync(join(root, parent))) return [];
      return readdirSync(join(root, parent), { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(root, parent, d.name, "package.json")))
        .map((d) => `${parent}/${d.name}`);
    });
    expect(dirs).toContain("packages/ui");
    const bundlers = dirs.filter((d) => /\bvite build\b/.test(JSON.parse(readFileSync(join(root, d, "package.json"), "utf8")).scripts?.build ?? ""));
    expect([...BUNDLE_DISTS].sort()).toEqual(bundlers.map((d) => `${d}/dist`).sort());
  });

  it("runs before every root script that builds @inspa/ui through turbo", () => {
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const name of ["build", "pree2e"]) expect(scripts[name]).toMatch(/^node scripts\/clear-bundle-dist\.mjs && turbo run build /);
  });
});

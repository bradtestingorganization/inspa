import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devServerFor, nodeModulesWith, nodeModulesWithVite, renderRoutes } from "./dom.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-eval-dom-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("nodeModulesWithVite", () => {
  it("finds the nearest install that has Vite, past one that doesn't (a workspace app's hoisted deps)", () => {
    const app = join(dir, "examples", "app");
    mkdirSync(join(app, "node_modules", ".cache"), { recursive: true });
    expect(nodeModulesWithVite(app)).toBeNull();
    mkdirSync(join(dir, "node_modules", "vite"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "vite", "package.json"), "{}");
    expect(nodeModulesWithVite(app)).toBe(join(dir, "node_modules"));
    mkdirSync(join(app, "node_modules", "vite"), { recursive: true });
    writeFileSync(join(app, "node_modules", "vite", "package.json"), "{}");
    expect(nodeModulesWithVite(app)).toBe(join(app, "node_modules"));
  });
});

describe("nodeModulesWith", () => {
  it("finds the nearest install that has the named package (Astro's for an Astro app)", () => {
    const app = join(dir, "app");
    mkdirSync(join(app, "node_modules", "vite"), { recursive: true });
    writeFileSync(join(app, "node_modules", "vite", "package.json"), "{}");
    expect(nodeModulesWith(app, "astro")).toBeNull();
    mkdirSync(join(dir, "node_modules", "astro"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "astro", "package.json"), "{}");
    expect(nodeModulesWith(app, "astro")).toBe(join(dir, "node_modules"));
  });
});

describe("devServerFor", () => {
  it("picks Astro's dev server for an astro.config, Vite's for a vite.config, and none for neither", () => {
    expect(devServerFor(dir)).toBeNull();
    writeFileSync(join(dir, "vite.config.ts"), "export default {};");
    expect(devServerFor(dir)).toEqual({ kind: "vite", configFile: join(dir, "vite.config.ts") });
    // An Astro app may carry a vite.config too; Astro's own dev server is the one that renders .astro pages.
    writeFileSync(join(dir, "astro.config.mjs"), "export default {};");
    expect(devServerFor(dir)).toEqual({ kind: "astro", configFile: join(dir, "astro.config.mjs") });
  });
});

describe("renderRoutes", () => {
  it("renders nothing for no routes, and refuses an app with no Vite or Astro config", async () => {
    await expect(renderRoutes(dir, dir, [])).resolves.toEqual({});
    await expect(renderRoutes(dir, dir, ["/"])).rejects.toThrow(/not a Vite or Astro app/);
  });

  it("says Astro isn't installed for an Astro app with no install", async () => {
    writeFileSync(join(dir, "astro.config.mjs"), "export default {};");
    await expect(renderRoutes(dir, dir, ["/"])).rejects.toThrow(/no Astro installed/);
  });
});

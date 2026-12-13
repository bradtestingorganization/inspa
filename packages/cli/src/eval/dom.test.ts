import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeModulesWithVite, renderRoutes } from "./dom.js";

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

describe("renderRoutes", () => {
  it("renders nothing for no routes, and refuses an app with no Vite config", async () => {
    await expect(renderRoutes(dir, dir, [])).resolves.toEqual({});
    await expect(renderRoutes(dir, dir, ["/"])).rejects.toThrow(/not a Vite app/);
  });
});

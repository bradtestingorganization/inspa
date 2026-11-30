// #851: where a deployed preview was built, from one file name its build recorded and the clone on disk.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRootOf } from "./build-root.js";

let clone = "";
beforeEach(() => {
  clone = mkdtempSync(path.join(tmpdir(), "inspa-build-root-"));
  mkdirSync(path.join(clone, "src", "ui"), { recursive: true });
  mkdirSync(path.join(clone, "node_modules", "lib"), { recursive: true });
  writeFileSync(path.join(clone, "src", "App.tsx"), "export {};\n");
  writeFileSync(path.join(clone, "src", "ui", "Button.tsx"), "export {};\n");
  writeFileSync(path.join(clone, "node_modules", "lib", "index.js"), "\n");
});
afterEach(() => rmSync(clone, { recursive: true, force: true }));

describe("buildRootOf", () => {
  it("is the folder before the longest tail that is a file in the clone", () => {
    expect(buildRootOf(clone, "/vercel/path0/src/App.tsx")).toBe("/vercel/path0");
    expect(buildRootOf(clone, "/home/runner/work/app/app/src/ui/Button.tsx?v=1")).toBe("/home/runner/work/app/app");
    expect(buildRootOf(clone, "C:\\build\\src\\ui\\Button.tsx")).toBe("C:/build");
  });

  it("is null for a relative name, a file the clone does not have, or one under node_modules", () => {
    expect(buildRootOf(clone, "src/App.tsx")).toBeNull();
    expect(buildRootOf(clone, "/vercel/path0/src/Missing.tsx")).toBeNull();
    expect(buildRootOf(clone, "/vercel/path0/node_modules/lib/index.js")).toBeNull();
    expect(buildRootOf(clone, "/vercel/path0/../../etc/hosts")).toBeNull();
  });
});

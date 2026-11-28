/**
 * The tool registry is the folder (tools/index.ts): every tool a module here exports is served, in file
 * order, with no hand-written list in between. Four tools once shipped with tests but were never
 * registered; this is the test that would have failed.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_TOOLS, toolModuleFiles, toolsOf } from "./index.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));

describe("MCP tool registry", () => {
  it("serves every tool exported by a module in this folder, in file order", async () => {
    const expected: string[] = [];
    for (const f of toolModuleFiles()) {
      const mod = (await import(pathToFileURL(path.join(DIR, f)).href)) as Record<string, unknown>;
      expected.push(...toolsOf(mod).map((t) => t.name));
    }
    expect(ALL_TOOLS.map((t) => t.name)).toEqual(expected);
    expect(expected.length).toBeGreaterThanOrEqual(18);
  });

  it("includes the tools the hand-written list had dropped", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    for (const n of ["compare_with_main", "get_component", "get_page_errors", "record_step"]) expect(names).toContain(n);
  });

  it("has no duplicate tool names", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("skips tests, typings and the index itself", () => {
    const files = toolModuleFiles();
    expect(files).not.toContain("index.ts");
    expect(files.some((f) => f.includes(".test."))).toBe(false);
    expect(files).toContain("selection.ts");
  });
});

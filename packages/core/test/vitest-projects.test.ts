import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { glob } from "tinyglobby";
import { afterAll, describe, expect, it } from "vitest";
import rootConfig from "../../../vitest.config";

// #370: e2e copies examples/ledgerly to examples/.e2e-*; the root projects glob must not pick those up,
// or a unit run started during e2e fails with a duplicate "ledgerly" project.
describe("root vitest projects glob", () => {
  const root = mkdtempSync(join(tmpdir(), "inspa-projects-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("matches example apps but skips examples/.e2e-* temp copies", async () => {
    for (const dir of ["ledgerly", ".e2e-original-tile-abc123"]) {
      mkdirSync(join(root, "examples", dir), { recursive: true });
      writeFileSync(join(root, "examples", dir, "vitest.config.ts"), "export default {};\n");
    }
    const projects = (rootConfig as { test?: { projects?: unknown[] } }).test?.projects ?? [];
    const pattern = projects.find((p): p is string => typeof p === "string" && p.startsWith("examples/"));
    expect(pattern).toBeDefined();
    // Same options vitest uses to resolve project globs (dot: true).
    const matches = await glob([pattern!], { cwd: root, dot: true, onlyFiles: false, expandDirectories: false });
    expect(matches).toEqual(["examples/ledgerly/vitest.config.ts"]);
  });
});

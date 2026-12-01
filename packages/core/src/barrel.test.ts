import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as core from "./index.js";
// @ts-expect-error plain .mjs script without type declarations
import { fixBarrel } from "../scripts/fix-barrel.mjs";

const FIX = "run `npm run fix-barrel -w packages/core` (from product/) to rewrite index.ts as a clean barrel";

// index.ts is merged with git's `union` driver (product/.gitattributes), which is only
// safe while the file holds nothing but sorted, one-per-line `export * from` statements.
describe("core barrel (src/index.ts)", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n"); // CRLF checkouts
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"));

  it("contains only `export * from` lines", () => {
    for (const line of code) expect(line, `bad barrel line; ${FIX}`).toMatch(/^export \* from "\.\/[\w./-]+\.js";$/);
  });

  // Sorted order is the convention (it keeps inserts apart), but not enforced: a union
  // merge of two inserts at the same spot can land them in either order, and that's fine.
  it("has no duplicate lines (a union merge of the same addition on both sides)", () => {
    expect(code, FIX).toEqual([...new Set(code)]);
  });

  // export * silently drops a name two modules both export, so list every runtime export
  // that used to be named explicitly in index.ts.
  it("still exposes the public API", () => {
    for (const name of [
      "formatSourceLabel",
      "parseSourceLocation",
      "FakeAgent",
      "applyFakeEdit",
      "fakeEditFor",
      "variantLetter",
      "FAKE_PALETTE",
      "ClaudeAgent",
      "checkToolUse",
      "buildClaudePrompt",
      "buildEditPrompt",
      "describeHistory",
      "describeAlso",
      "ALLOWED_TOOLS",
      "DISALLOWED_TOOLS",
      "isInside",
      "resolveInside",
      "getAgent",
      "AGENT_NAMES",
      "runEdit",
      "projectContext",
      "minimalContext",
      "isEditRunning",
      "DEFAULT_EDIT_TIMEOUT_MS",
      "scopeContext",
      "describeScope",
      "snapshotTree",
      "diffSnapshots",
      "buildContext",
      "runChecks",
      "hasHardFailure",
      "nodeVersionOk",
      "checkNode",
      "checkGit",
      "checkVitePlugin",
      "checkGh",
      "checkAgent",
      "VITE_CONFIG_NAMES",
      "CLAUDE_SDK",
      "nodeDoctorDeps",
      "coreModuleDir",
      "addInspaPlugin",
      "PLUGIN_PACKAGE",
      "tryAgent",
      "buildTrialContext",
      "firstJsxLine",
      "claudeHint",
      "DEFAULT_DEMO_DIR",
      "DEFAULT_FILE",
      "createSession",
      "loadSession",
      "listSessions",
      "checkpoint",
      "goTo",
      "undo",
      "redo",
      "diff",
      "stepDiff",
      "dropStep",
      "SessionConflictError",
      "buildFileDiff",
    ]) {
      expect(core).toHaveProperty(name);
    }
  });

  it("fix-barrel turns a union-mangled file back into a clean barrel", () => {
    const mangled = [
      "/**\n * doc\n */",
      "",
      'export * from "./b.js";',
      'export * from "./a.js";',
      'export { x, y } from "./a.js";',
      "export {",
      "  z,",
      '} from "./c/d.js";',
      'export type { T } from "./b.js";',
      'export * from "./b.js";',
      "",
    ].join("\n");
    expect(fixBarrel(mangled)).toBe('/**\n * doc\n */\n\nexport * from "./a.js";\nexport * from "./b.js";\nexport * from "./c/d.js";\n');
    expect(fixBarrel(source)).toBe(source);
  });
});

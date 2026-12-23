import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { nextEnv, nextRootEnv } from "./next-root.js";

const top = mkdtempSync(path.join(tmpdir(), "inspa-next-root-"));
afterEach(() => rmSync(top, { recursive: true, force: true }));

it("a design's Next.js looks for packages from the repository's top; the project's own is left alone", () => {
  mkdirSync(path.join(top, ".git"));
  const app = path.join(top, "apps", "web");
  const design = path.join(app, ".inspa", "worktrees", "designs", "new-design", "apps", "web");
  expect(nextRootEnv(app)).toEqual({});
  expect(nextRootEnv(design)).toEqual({ NEXT_PRIVATE_OUTPUT_TRACE_ROOT: top });
  // A version is made inside a design.
  expect(nextRootEnv(path.join(design, ".inspa", "worktrees", "louder-a"))).toEqual({ NEXT_PRIVATE_OUTPUT_TRACE_ROOT: top });
});

it("next dev is not told that a coding agent runs it, so it writes no AGENTS.md or CLAUDE.md into the app", () => {
  expect(nextEnv(top, { CLAUDECODE: "1", PATH: "/bin" })).toEqual({ CLAUDECODE: "" });
});

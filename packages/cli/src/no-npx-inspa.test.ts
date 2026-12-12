// The ON-7 lint (#1609): no new literal "npx" + " inspa" in packages/ outside tests. Nothing is
// published, so that line fails in a terminal; use `inspaCommand` (@inspa/protocol) for the
// published form or `inspaHere` / `localInspaCommand` for the command that runs on this machine.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));
const NEEDLE = ["npx", "inspa"].join(" ");

/**
 * Editor-owned files that still say it, with their counts today (#1609 lists them for an editor
 * follow-up). A count may only go down: lower it here when one is fixed.
 */
const ALLOWED: Record<string, number> = {
  "editor/src/import/StartSheets.tsx": 2,
  "ui/src/api/client.ts": 1,
  "ui/src/editor2/shareHost.ts": 1,
  "ui/src/protocol.ts": 3,
};

const SKIP_DIRS = new Set(["node_modules", "dist", "test", "tests", "e2e", "coverage", ".turbo"]);
const SCANNED = /\.(ts|tsx|js|mjs|cjs|json|md|html|css)$/;
const IS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Every file under `root` (relative, forward slashes) that says it, with how many times. */
export function findNpxInspa(root: string): Record<string, number> {
  const hits: Record<string, number> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(join(dir, e.name));
        continue;
      }
      if (!SCANNED.test(e.name) || IS_TEST.test(e.name) || e.name === "CHANGELOG.md") continue;
      const file = join(dir, e.name);
      const n = readFileSync(file, "utf8").split(NEEDLE).length - 1;
      if (n > 0) hits[relative(root, file).split(sep).join("/")] = n;
    }
  };
  walk(root);
  return hits;
}

/** The hits the allowlist doesn't cover: new files, or more than the allowed count. */
export function newNpxInspa(hits: Record<string, number>, allowed: Record<string, number> = ALLOWED): string[] {
  return Object.entries(hits)
    .filter(([file, n]) => n > (allowed[file] ?? 0))
    .map(([file, n]) => `${file} (${n})`);
}

describe(`no literal "${NEEDLE}" in packages/ (#1609, ON-7)`, () => {
  it("finds none outside the editor-owned allowlist", () => {
    expect(newNpxInspa(findNpxInspa(PACKAGES))).toEqual([]);
  });

  it("fails on a planted string, and skips tests, CHANGELOGs and dist", () => {
    const root = mkdtempSync(join(tmpdir(), "inspa-npx-lint-"));
    try {
      mkdirSync(join(root, "cli/src"), { recursive: true });
      mkdirSync(join(root, "cli/dist"), { recursive: true });
      mkdirSync(join(root, "ui/src/api"), { recursive: true });
      writeFileSync(join(root, "cli/src/planted.ts"), `export const HINT = "run \`${NEEDLE}\` here";\n`);
      writeFileSync(join(root, "cli/src/planted.test.ts"), `"${NEEDLE}"`);
      writeFileSync(join(root, "cli/dist/planted.js"), `"${NEEDLE}"`);
      writeFileSync(join(root, "cli/CHANGELOG.md"), `${NEEDLE}`);
      writeFileSync(join(root, "ui/src/api/client.ts"), `"${NEEDLE}" "${NEEDLE}"`);
      expect(findNpxInspa(root)).toEqual({ "cli/src/planted.ts": 1, "ui/src/api/client.ts": 2 });
      expect(newNpxInspa(findNpxInspa(root))).toEqual(["cli/src/planted.ts (1)", "ui/src/api/client.ts (2)"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

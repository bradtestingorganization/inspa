// The e2e fixed-sleep ratchet (#1495): what counts and the allowlist rules. See lint-e2e-sleeps.mjs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOW_FILE, isScanned, main, scanText } from "./lint-e2e-sleeps.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A fixture repo: `files` is `{ path: text }`, `allow` the allowlist (omitted: none checked in). */
function fixture(files, allow) {
  const root = mkdtempSync(join(tmpdir(), "e2e-sleeps-"));
  roots.push(root);
  for (const [path, text] of Object.entries({ ...files, ...(allow ? { [ALLOW_FILE]: JSON.stringify(allow) } : {}) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function run(root, ...argv) {
  const out = [];
  const err = [];
  const code = main(argv, { root, log: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const sleeps = (...ms) => ms.map((n) => `  await page.waitForTimeout(${n});\n`).join("");
const spec = (...ms) => `import { test } from "@playwright/test";\ntest("t", async ({ page }) => {\n${sleeps(...ms)}});\n`;
const allowed = (root) => JSON.parse(readFileSync(join(root, ALLOW_FILE), "utf8"));

describe("fixed sleeps of a second or more in e2e (#1495)", () => {
  it("passes on the repo with the checked-in allowlist", () => {
    const { code, err } = run(REPO);
    expect(err).toBe("");
    expect(code).toBe(0);
  });

  it("counts the literal and the `_` separated forms from 1000 ms, not shorter or computed ones", () => {
    const text = spec(1500, "1_500", 1000, "10_000", 999, 500, "MAX_MS + 1000", "ms");
    expect(scanText("e2e/a.spec.ts", text).map((f) => [f.line, f.ms])).toEqual([
      [3, 1500],
      [4, 1500],
      [5, 1000],
      [6, 10000],
    ]);
    expect(scanText("e2e/a.spec.ts", "await page.waitForTimeout( 2_500 );")).toEqual([{ file: "e2e/a.spec.ts", line: 1, ms: 2500 }]);
  });

  it("reads specs and helpers under e2e/, not fixtures, snapshots or other folders", () => {
    expect(isScanned("e2e/editor-runs.spec.ts")).toBe(true);
    expect(isScanned("e2e/helpers.ts")).toBe(true);
    expect(isScanned("e2e/fixtures/app/src/main.ts")).toBe(false);
    expect(isScanned("e2e/v3-canvas.spec.ts-snapshots/x.ts")).toBe(false);
    expect(isScanned("packages/ui/src/a.test.ts")).toBe(false);
    expect(isScanned("e2e/notes.md")).toBe(false);
  });

  it("fails on a new file with a long sleep, naming the file and line and pointing to the clock helper", () => {
    const root = fixture({ "e2e/old.spec.ts": spec(1500), "e2e/new.spec.ts": spec(300, 1500) }, { "e2e/old.spec.ts": 1 });
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain("e2e/new.spec.ts: fixed sleeps of 1000 ms or more in a file that had none");
    expect(err).toContain("e2e/new.spec.ts:4: waitForTimeout(1500)");
    expect(err).toContain("stillAfter");
    expect(err).toContain("e2e/clock.ts");
    expect(err).not.toContain("e2e/old.spec.ts");
  });

  it("fails when a file's count goes up, in either form", () => {
    for (const added of ["1500", "1_500"]) {
      const root = fixture({ "e2e/a.spec.ts": spec(2500, added) }, { "e2e/a.spec.ts": 1 });
      const { code, err } = run(root);
      expect(code).toBe(1);
      expect(err).toContain(`e2e/a.spec.ts: 2 fixed sleeps of 1000 ms or more, ${ALLOW_FILE} allows 1`);
      expect(err).toContain("e2e/a.spec.ts:4: waitForTimeout(1500)");
      expect(err).toContain("e2e/clock.ts");
    }
  });

  it("asks for the list to be lowered when a count went down, and --update lowers it", () => {
    const root = fixture({ "e2e/a.spec.ts": spec(1500), "e2e/b.spec.ts": spec(400) }, { "e2e/a.spec.ts": 3, "e2e/b.spec.ts": 1 });
    const before = run(root);
    expect(before.code).toBe(1);
    expect(before.err).toContain(`e2e/a.spec.ts: 1 fixed sleeps of 1000 ms or more, ${ALLOW_FILE} still says 3`);
    expect(before.err).toContain("e2e/b.spec.ts: 0 fixed sleeps");
    const update = run(root, "--update");
    expect(update.code).toBe(0);
    expect(allowed(root)).toEqual({ "e2e/a.spec.ts": 1 });
    expect(run(root).code).toBe(0);
  });

  it("refuses --update while a count went up or a new file appeared; --force writes it (platform only)", () => {
    const allow = { "e2e/a.spec.ts": 1 };
    const raised = fixture({ "e2e/a.spec.ts": spec(1500, "1_500") }, allow);
    const refused = run(raised, "--update");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("--update only lowers counts");
    expect(allowed(raised)).toEqual(allow);

    const fresh = fixture({ "e2e/a.spec.ts": spec(1500), "e2e/b.spec.ts": spec(4000) }, allow);
    expect(run(fresh, "--update").code).toBe(1);
    expect(allowed(fresh)).toEqual(allow);

    expect(run(raised, "--update", "--force").code).toBe(0);
    expect(allowed(raised)).toEqual({ "e2e/a.spec.ts": 2 });
  });
});

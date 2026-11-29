// The flaky reporter (#749) on a real Playwright run of a fixture: one test passes, one fails then passes on its
// retry (flaky), one fails both attempts. Only the flaky one lands in flaky.json and the job summary.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { firstLine, summaryMarkdown } from "./flaky-reporter.mjs";

const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), "inspa-flaky-reporter-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("flaky reporter", () => {
  it("lists only the test that passed on its retry, with both errors' first lines", () => {
    writeFileSync(
      join(dir, "fixture.spec.mjs"),
      [
        // The fixture lives in a temporary folder, so it imports Playwright by its path in this repo.
        `import { expect, test } from ${JSON.stringify(join(repo, "node_modules/@playwright/test/index.mjs"))};`,
        'test("passes", () => {});',
        'test.describe("group", () => {',
        '  test("flaky once", ({}, info) => { expect(info.retry, "first attempt fails").toBe(1); });',
        "});",
        'test("always fails", () => { throw new Error("broken for good"); });',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "fixture.config.mjs"),
      [
        "export default {",
        `  testDir: ${JSON.stringify(dir)},`,
        '  testMatch: "fixture.spec.mjs",',
        `  outputDir: ${JSON.stringify(join(dir, "test-results"))},`,
        "  retries: 1,",
        "  workers: 1,",
        `  reporter: [[${JSON.stringify(join(repo, "e2e/flaky-reporter.mjs"))}]],`,
        '  projects: [{ name: "fixture" }],',
        "};",
        "",
      ].join("\n"),
    );
    const out = join(dir, "flaky.json");
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const run = spawnSync(
      process.execPath,
      [join(repo, "node_modules/@playwright/test/cli.js"), "test", "-c", join(dir, "fixture.config.mjs")],
      { cwd: repo, encoding: "utf8", env: { ...process.env, CI: "", INSPA_FLAKY_JSON: out, GITHUB_STEP_SUMMARY: summary } },
    );
    expect(run.status, run.stdout + run.stderr).toBe(1); // "always fails" keeps the run red
    const { flaky } = JSON.parse(readFileSync(out, "utf8"));
    expect(flaky).toHaveLength(1);
    expect(flaky[0]).toMatchObject({ file: "fixture.spec.mjs", line: 4, title: "group › flaky once", project: "fixture" });
    expect(flaky[0].errors).toHaveLength(1);
    expect(flaky[0].errors[0]).toContain("first attempt fails");
    const md = readFileSync(summary, "utf8");
    expect(md).toContain("### Flaky (passed on retry)");
    expect(md).toContain("`fixture.spec.mjs:4` › group › flaky once");
    expect(md).not.toContain("always fails");
  }, 60_000);

  it("says none on a run without a flaky test", () => {
    expect(summaryMarkdown([])).toContain("None in this job.");
  });

  it("keeps an error's first line without colours", () => {
    expect(firstLine("\u001b[31mError: boom\u001b[39m\n  at x")).toBe("Error: boom");
  });
});

// scripts/onboarding-os.mjs (#1611, ON-9): the profile with spaces and a non-ASCII user name, one OS's results from a
// Playwright JSON report, the summary of every OS and the lane bug's body. And the workflow that calls it.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bugMarkdown, collect, isRed, outcomeOf, PROFILE_USER, profileEnv, summaryMarkdown, timingOf } from "./onboarding-os.mjs";

const PRODUCT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(PRODUCT, "scripts", "onboarding-os.mjs");
const tmp = mkdtempSync(join(tmpdir(), "onboarding-os-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const timing = (stack, ms) => ({ type: "timing", description: `${stack} ${JSON.stringify(ms)}` });
const ACCEPTED = { launch: 700, open: 500, dev: 1700, frame: 1400, prompt: 1600, landed: 400, accepted: 20, total: 6320 };
const CHANGE = { launch: 650, open: 480, dev: 1500, overlay: 900, select: 120, edit: 300, total: 3950 };

/** A Playwright JSON report shaped as 1.63 writes it: file suite → describe suite (the stack) → spec → test. */
function report(tests) {
  return {
    suites: Object.entries(tests).map(([project, stacks]) => ({
      title: `${project}.spec.ts`,
      specs: [],
      suites: Object.entries(stacks).map(([stack, t]) => ({
        title: stack,
        specs: [
          {
            title: `${stack}: the flow`,
            tests: [{ projectName: project, expectedStatus: "passed", annotations: [], results: [{ status: "passed", annotations: [] }], ...t }],
          },
        ],
      })),
    })),
  };
}

describe("profile", () => {
  it("puts every temp and Windows profile folder under a user name with a space and letters outside ASCII", () => {
    const win = profileEnv("D:\\a\\_temp", "win32", { browsers: "C:\\pw", compatCache: "C:\\cc" });
    expect(PROFILE_USER).toMatch(/ /);
    expect([...PROFILE_USER].some((c) => c.charCodeAt(0) > 127)).toBe(true);
    expect(win.USERPROFILE).toBe(`D:\\a\\_temp\\Users\\${PROFILE_USER}`);
    for (const k of ["TEMP", "TMP", "TMPDIR", "APPDATA", "LOCALAPPDATA"]) expect(win[k].startsWith(`${win.USERPROFILE}\\`), k).toBe(true);
    expect(win.PLAYWRIGHT_BROWSERS_PATH).toBe("C:\\pw");
    expect(win.INSPA_COMPAT_CACHE).toBe("C:\\cc");
    const mac = profileEnv("/tmp/r", "darwin");
    expect(mac.TMPDIR).toBe(`/tmp/r/Users/${PROFILE_USER}/tmp`);
    expect(mac.USERPROFILE).toBeUndefined();
  });

  it("writes the environment to GITHUB_ENV as UTF-8 and makes the folders", () => {
    const envFile = join(tmp, "github-env");
    writeFileSync(envFile, "");
    const r = spawnSync(process.execPath, [SCRIPT, "profile", "--root", join(tmp, "root dir"), "--github-env", envFile], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const env = Object.fromEntries(
      readFileSync(envFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    expect(env.TMPDIR).toContain(PROFILE_USER);
    expect(env.PLAYWRIGHT_BROWSERS_PATH).toBeTruthy();
    expect(spawnSync("test", ["-d", env.TMPDIR]).status).toBe(0);
  });
});

describe("collect", () => {
  it("reads each stack's outcome and ON-8's phase times from the report", () => {
    const r = collect(
      report({
        "first-accepted": {
          vite: { status: "expected", annotations: [timing("vite", ACCEPTED)] },
          next16: { status: "expected", expectedStatus: "failed", annotations: [{ type: "fail", description: "#1586: no selection token" }] },
        },
        "first-change": { vite: { status: "expected", results: [{ status: "passed", annotations: [timing("vite", CHANGE)] }] } },
        other: { x: { status: "unexpected" } },
      }),
      "linux",
      "repo CLI",
    );
    expect(r.rows).toEqual([
      { spec: "first-accepted", stack: "vite", outcome: "passed", ms: ACCEPTED, error: "" },
      { spec: "first-accepted", stack: "next16", outcome: "expected failure", ms: null, error: "#1586: no selection token" },
      { spec: "first-change", stack: "vite", outcome: "passed", ms: CHANGE, error: "" },
    ]);
    expect(isRed(r)).toBe(false);
  });

  it("calls a failed or flaky test red and keeps its first error line", () => {
    const test = {
      status: "unexpected",
      results: [{ status: "failed", errors: [{ message: "\u001b[31mError: vite: prompt over budget\u001b[39m\n  at x" }] }],
    };
    const r = collect(report({ "first-accepted": { vite: test } }), "windows", "bundle");
    expect(r.rows[0]).toMatchObject({ outcome: "failed", error: "Error: vite: prompt over budget" });
    expect(isRed(r)).toBe(true);
    expect(outcomeOf({ status: "flaky" })).toBe("flaky");
    expect(outcomeOf({ status: "skipped" })).toBe("skipped");
    expect(timingOf({ annotations: [{ type: "timing", description: "vite not json" }] })).toBeNull();
  });

  it("calls an OS with no report, or none of the two specs, red", () => {
    expect(isRed({ os: "macos", rows: [], missing: true })).toBe(true);
    expect(isRed(collect(report({ other: { x: {} } }), "macos", "-"))).toBe(true);
  });
});

describe("summary and bug", () => {
  const linux = { os: "linux", runsOn: "repo CLI", rows: [{ spec: "first-accepted", stack: "vite", outcome: "passed", ms: ACCEPTED, error: "" }] };
  const windows = {
    os: "windows",
    runsOn: "desktop bundle",
    rows: [{ spec: "first-accepted", stack: "vite", outcome: "failed", ms: null, error: "Error: no node.exe" }],
  };

  it("tables every OS's phase times in the spec's own phase order", () => {
    const md = summaryMarkdown([linux, windows], { runUrl: "https://x/run/1" });
    expect(md).toContain("| linux | repo CLI | green |");
    expect(md).toContain("| windows | desktop bundle | **red** |");
    expect(md).toContain("| OS | stack | outcome | launch | open | dev | frame | prompt | landed | accepted | total |");
    expect(md).toContain("| linux | vite | passed | 700 | 500 | 1700 | 1400 | 1600 | 400 | 20 | 6320 |");
    expect(md).toContain("| windows | vite | failed | - | - | - | - | - | - | - | - |");
    expect(md).toContain("- windows vite: Error: no node.exe");
    expect(md).not.toContain("direct edit (ON-6)");
    // No test reported phase times: the table still has its OS, stack, outcome and total columns.
    const none = summaryMarkdown([{ os: "linux", rows: [{ spec: "first-change", stack: "vite", outcome: "expected failure", ms: null, error: "" }] }]);
    expect(none).toContain("| OS | stack | outcome | total |\n| --- | --- | --- | ---: |\n| linux | vite | expected failure | - |");
  });

  it("writes a bug only when an OS is red", () => {
    expect(bugMarkdown([linux])).toBe("");
    const bug = bugMarkdown([linux, windows], { runUrl: "https://x/run/1", sha: "0123456789abcdef" });
    expect(bug).toContain("red on windows** at `0123456`");
    expect(bug).toContain("onboarding-os-<os>");
  });

  it("the CLI names an OS that sent nothing as missing", () => {
    const dir = join(tmp, "results");
    mkdirSync(join(dir, "onboarding-os-json-linux"), { recursive: true });
    writeFileSync(join(dir, "onboarding-os-json-linux", "linux.json"), JSON.stringify(linux));
    // A Playwright report beside them is not an OS's result.
    writeFileSync(join(dir, "playwright.json"), JSON.stringify({ suites: [] }));
    const out = join(tmp, "summary.md");
    const bug = join(tmp, "bug.md");
    const r = spawnSync(process.execPath, [SCRIPT, "summary", "--dir", dir, "--expect", "linux,macos,windows", "--out", out, "--bug", bug], {
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toContain("| macos | - | no results (the job ended before the report) |");
    expect(readFileSync(bug, "utf8")).toContain("red on macos, windows");
  });
});

describe("the workflow", () => {
  const yml = readFileSync(join(PRODUCT, ".github", "workflows", "onboarding-os.yml"), "utf8");

  it("runs nightly and on demand on macOS, Windows and Linux, and files bugs only outside pull requests", () => {
    expect(yml).toMatch(/schedule:\n\s+- cron:/);
    expect(yml).toContain("workflow_dispatch:");
    for (const os of ["ubuntu-latest", "macos-latest", "windows-latest"]) expect(yml).toContain(`os: ${os}`);
    expect(yml).toContain("fail-fast: false");
    expect(yml).toContain("if: github.event_name != 'pull_request'");
    // Only the summary job may write issues.
    expect(yml.match(/issues: write/g)).toHaveLength(1);
    expect(yml.indexOf("issues: write")).toBeGreaterThan(yml.indexOf("\n  summary:\n"));
  });

  it("runs ON-6 and ON-8's own specs, with the desktop bundle installed in the profile off Linux", () => {
    expect(yml).toContain("--project first-change");
    expect(yml).toContain('--project first-accepted"');
    expect(yml).toContain("bundle-runtime.mjs --no-build --out");
    expect(yml).toContain("INSPA_E2E_DESKTOP_RESOURCES=$dest");
    // Both specs run the bundle when it is installed (#1839), so the summary says so for every row, with no split.
    expect(yml).toContain('runs_on="desktop bundle installed in the profile"');
    expect(yml).not.toContain("first-change: repo CLI");
    expect(yml).toContain('runs_on="repo CLI (no desktop bundle on Linux)"');
    for (const spec of ["first-change", "first-accepted"]) {
      const src = readFileSync(join(PRODUCT, "e2e", `${spec}.spec.ts`), "utf8");
      expect(src, spec).toContain("process.env.INSPA_E2E_DESKTOP_RESOURCES");
      expect(src, spec).toContain("startLauncher(runtime ? { runtime } : {})");
      expect(src, spec).toContain("runs on: ${runsOn}");
    }
    expect(yml.indexOf("name: profile")).toBeLessThan(yml.indexOf("name: install the desktop bundle into the profile"));
  });
});

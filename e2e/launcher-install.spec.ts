// The launcher's Install step (#1476): opening a project whose packages are not installed shows
// "Installing what this project needs" with the current step in plain words.
//   - progress advances (a count of packages), and the raw output is only behind Details
//   - a successful install moves on to opening the project, and the same project then skips the step with no flash
//   - a failing install shows the cause in plain words with Retry and Copy details for an engineer; Retry works
//   - Cancel stops the install and leaves no process
// No network and no real install: a fake `npm` is first on the launcher's PATH (the pattern of
// packages/cli/src/launcher/install.test.ts) and does what the project's `fake-install.json` says.
// The fixture projects have no vite.config, so "moving on" ends on the launcher's own sentence about that:
// it is only said by the open that follows the step.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { isWindows, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const FAKE_NPM = `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("10.9.9"); process.exit(0); }
const plan = JSON.parse(fs.readFileSync("fake-install.json", "utf8"));
fs.appendFileSync("fake-pids.txt", process.pid + "\\n");
(async () => {
  for (const line of plan.lines || []) {
    console.log(line);
    if (plan.pause) await new Promise((r) => setTimeout(r, plan.pause));
  }
  if (plan.hang) {
    const kid = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.appendFileSync("fake-pids.txt", kid.pid + "\\n");
    process.on("SIGTERM", () => {}); // a manager that ignores a polite stop
    setInterval(() => {}, 1000);
    return;
  }
  if (!plan.exit) fs.mkdirSync("node_modules", { recursive: true });
  process.exit(plan.exit || 0);
})();
`;

const tgz = (name: string) => `npm http fetch GET 200 https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz 12ms`;
const OK_LINES = ["npm info using npm@10.9.9", "npm http fetch GET 200 https://registry.npmjs.org/is-odd 12ms", tgz("is-odd"), tgz("is-number"), tgz("kind-of"), "added 3 packages in 2s"];
const OFFLINE_LINES = ["npm info using npm@10.9.9", "npm error code ENOTFOUND", "npm error network request to https://registry.npmjs.org/is-odd failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org"];
const TITLE = "Installing what this project needs";
const NOT_AN_APP = "doesn't look like an app Inspa can open";

interface Plan {
  lines: string[];
  exit?: number;
  pause?: number;
  hang?: boolean;
}

let launcher: E2eLauncher | undefined;
let url = "";
let tmp = "";

/** A project that has never been installed: a package.json, a lockfile naming three packages, no node_modules. */
function fixture(name: string, plan: Plan): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, dependencies: { "is-odd": "^1.0.0" } }));
  const packages = { "": { name }, "node_modules/is-odd": {}, "node_modules/is-number": {}, "node_modules/kind-of": {} };
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  setPlan(dir, plan);
  return dir;
}
const setPlan = (dir: string, plan: Plan) => writeFileSync(join(dir, "fake-install.json"), JSON.stringify(plan));
const pids = (dir: string) => (existsSync(join(dir, "fake-pids.txt")) ? readFileSync(join(dir, "fake-pids.txt"), "utf8").split("\n").filter(Boolean).map(Number) : []);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Type a folder into the home's path field and open it. */
async function open(page: Page, dir: string) {
  const field = page.getByLabel("Folder path");
  await field.fill(dir);
  await field.press("Enter");
}

/** Record, from now on, every text the page shows in the places this spec cares about. */
async function watch(page: Page) {
  await page.evaluate(() => {
    const seen = { headings: new Set<string>(), counts: new Set<string>(), now: new Set<string>() };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const read = () => {
      const text = (sel: string) => document.querySelector(sel)?.textContent ?? "";
      if (text("#ipl-setup-title")) seen.headings.add(text("#ipl-setup-title"));
      if (text('[data-testid="install-count"]')) seen.counts.add(text('[data-testid="install-count"]'));
      if (text('[data-testid="install-now"]')) seen.now.add(text('[data-testid="install-now"]'));
    };
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    read();
  });
}
const seen = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __seen: Record<"headings" | "counts" | "now", Set<string>> }).__seen;
    return { headings: [...s.headings], counts: [...s.counts], now: [...s.now] };
  });

test.skip(isWindows, "the fake package manager is a script with a shebang line");

test.beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-launcher-install-")));
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin", "npm"), FAKE_NPM);
  chmodSync(join(tmp, "bin", "npm"), 0o755);
  // The fake npm comes first on PATH. The launcher's config dir and git config are its own (launcher-helpers.ts).
  launcher = await startLauncher({ env: { PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH ?? ""}` } });
  url = launcher.url;
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

test("a project that needs an install shows the step, progress advances, Details has the raw log, and success moves on", async ({ page }) => {
  const project = fixture("fresh", { lines: OK_LINES, pause: 700 });
  await page.goto(url);
  await watch(page);
  await open(page, project);

  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  await expect(page.getByRole("heading", { name: TITLE })).toBeFocused();
  // The current step, in plain words, with a count that moves.
  await expect(page.getByTestId("install-now")).toHaveText("Getting 3 packages");
  const bar = page.getByRole("progressbar", { name: "Packages" });
  await expect(bar).toHaveAttribute("aria-valuemax", "3");
  // The raw output is nowhere until Details is opened.
  await expect(page.getByText("npm http fetch")).toHaveCount(0);
  const details = page.getByRole("button", { name: "Details", exact: true });
  await details.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("log", { name: "Install details" })).toContainText(tgz("is-odd"));
  await page.screenshot({ path: test.info().outputPath("install-running.png") });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("log")).toHaveCount(0);

  // Done: the launcher goes on to open the project (these fixtures are not apps, and it says so).
  await expect(page.getByTestId("launcher-error")).toContainText(NOT_AN_APP, { timeout: 30_000 });
  await expect(page.getByTestId("install-step")).toHaveCount(0);
  expect(existsSync(join(project, "node_modules"))).toBe(true);
  const first = await seen(page);
  expect(first.headings).toContain(TITLE);
  expect(first.counts.length, `counts seen: ${first.counts.join(", ")}`).toBeGreaterThanOrEqual(2); // it advanced
  expect(first.counts.every((c) => /^[0-3] of 3$/.test(c))).toBe(true);
  expect(pids(project).length).toBe(1);

  // The same project again: its packages are installed, so the step is never drawn.
  await page.reload();
  await watch(page);
  await open(page, project);
  await expect(page.getByTestId("launcher-error")).toContainText(NOT_AN_APP, { timeout: 30_000 });
  const second = await seen(page);
  expect(second.headings).not.toContain(TITLE);
  expect(second.now).toEqual([]);
  expect(pids(project).length).toBe(1); // and no second install ran
});

test("a failing install says why in plain words, with Retry and Copy details for an engineer; Retry works", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const project = fixture("broken", { lines: OFFLINE_LINES, exit: 1 });
  await page.goto(url);
  await open(page, project);

  const failure = page.getByTestId("install-failure");
  await expect(failure).toContainText("this computer could not reach the package registry (registry.npmjs.org)", { timeout: 30_000 });
  await expect(failure).toContainText("Check the internet connection");
  await expect(failure).toHaveAttribute("role", "alert");
  await expect(failure).not.toContainText("ENOTFOUND");
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry" });
  await expect(retry).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("install-failed.png") });

  await page.getByRole("button", { name: "Copy details for an engineer" }).click();
  await expect(page.getByText("Copied.")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(project);
  expect(copied).toContain("What happened: The packages could not be downloaded");
  expect(copied).toContain("getaddrinfo ENOTFOUND registry.npmjs.org");

  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByRole("log", { name: "Install details" })).toContainText("npm error code ENOTFOUND");

  // The connection is back: Retry, from the keyboard, installs and moves on.
  setPlan(project, { lines: OK_LINES, pause: 150 });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("install-failure")).toHaveCount(0);
  await expect(page.getByTestId("launcher-error")).toContainText(NOT_AN_APP, { timeout: 30_000 });
  expect(existsSync(join(project, "node_modules"))).toBe(true);
  expect(pids(project).length).toBe(2);
});

test("Cancel stops the install and leaves no process", async ({ page }) => {
  const project = fixture("slow", { lines: OK_LINES.slice(0, 3), hang: true });
  await page.goto(url);
  await open(page, project);
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  // The manager and a child of its own are running.
  await expect.poll(() => pids(project).length, { timeout: 30_000 }).toBe(2);
  expect(pids(project).every(alive)).toBe(true);

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(page.getByTestId("install-step")).toHaveCount(0);
  await expect.poll(() => pids(project).filter(alive), { timeout: 15_000 }).toEqual([]);
  expect(existsSync(join(project, "node_modules"))).toBe(false);
  await expect(page.getByTestId("launcher-error")).toHaveCount(0); // a cancel is not a failure
});

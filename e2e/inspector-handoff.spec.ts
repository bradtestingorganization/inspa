// E2E for loop criterion 6 (#246), with the fake agent and a stubbed `gh`: select an element →
// Inspector → change a value → Apply → the source file changes → the step shows in History →
// top-bar Hand off → the pushed `inspa/<session>` branch contains the inspector edit, a draft PR
// is "opened" via the stub, and the working tree, HEAD and index are exactly as they were.
//
// Like full-loop.spec.ts, the demo copy has a GitHub-looking `origin` whose pushes go to a local bare
// repo (`pushInsteadOf`), and a `gh` stub on PATH logs `gh pr create`: nothing leaves the machine.
import { type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, git, isWindows, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

const PR_URL = "https://github.test/acme/invoices/pull/7";
const ORIGIN = "https://github.com/acme/invoices.git";

let app = "";
let side = ""; // OS temp dir: bare remote, gh stub, gh call log
let remote = "";
let ghLog = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** `gh` stand-in: the handoff preflight (#192) passes, and `pr create` logs its args + body. */
function writeGhStub(binDir: string, logFile: string): void {
  const js = join(binDir, "gh-stub.mjs");
  writeFileSync(
    js,
    `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("gh version 0.0.0-e2e (stub)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log("Logged in (stub)"); process.exit(0); }
if (args[0] === "repo" && args[1] === "view") { console.log("WRITE"); process.exit(0); }
if (args[0] === "pr" && args[1] === "create") {
  const i = args.indexOf("--body-file");
  const body = i >= 0 ? readFileSync(args[i + 1], "utf8") : "";
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, body }) + "\\n");
  console.log(${JSON.stringify(PR_URL)});
  process.exit(0);
}
console.error("gh stub: unsupported " + args.join(" "));
process.exit(1);
`,
  );
  const sh = join(binDir, "gh");
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-inspector-handoff-");
  side = mkdtempSync(join(tmpdir(), "inspa-e2e-inspector-handoff-"));
  remote = join(side, "origin.git");
  git(side, "init", "-q", "--bare", remote);
  git(app, "remote", "add", "origin", ORIGIN);
  git(app, "config", `url.${remote}.pushInsteadOf`, ORIGIN);
  git(app, "push", "-q", "origin", "main");
  ghLog = join(side, "gh-calls.jsonl");
  writeGhStub(side, ghLog);
  const started = await startInspa(app, { PATH: `${side}${delimiter}${process.env.PATH ?? ""}` });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (side) await removeDir(side);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
  expect(side && existsSync(side), `temp dir ${side} should be removed`).toBeFalsy();
});

test("inspector → Apply → code changed → History step → Hand off → pushed branch + draft PR; working tree unchanged", async ({ page }) => {
  test.setTimeout(180_000);
  const rel = "src/billing/InvoicesPage.tsx";
  const file = join(app, rel);
  const original = readFileSync(file, "utf8");
  const useLine = original.split(/\r?\n/).findIndex((l) => l.includes(">New invoice</Button>")) + 1;
  expect(useLine).toBeGreaterThan(0);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });

  await test.step("select the button in the Inspector and change its padding to a token", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await expect(page.getByTestId("topbar-handoff")).toBeDisabled();
    await openPanel(page, "inspector");
    await expect(async () => {
      await target.click();
      await expect(panel).toContainText(`InvoicesPage.tsx:${useLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await panel.getByLabel("Padding", { exact: true }).fill("var(--space-3)");
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
  });

  await test.step("Apply → the source file changes and the preview reloads from code", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    expect(readFileSync(file, "utf8").split(/\r?\n/)[useLine - 1]).toContain('padding: "var(--space-3)"');
    await expect(target).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    // Under parallel load Vite can miss the hot update, so retry with an iframe reload (#298).
    await expectInApp(page, () =>
      expect.poll(() => target.evaluate((el) => getComputedStyle(el).paddingTop), { timeout: 20_000 }).toBe("12px"),
      75_000,
    );
  });

  await test.step("the inspector edit is a step in History", async () => {
    await openPanel(page, "history");
    const step = page.getByTestId("history-step-1");
    await expect(step).toBeVisible({ timeout: 10_000 });
    await expect(step).toContainText("InvoicesPage");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  const edited = readFileSync(file, "utf8");
  const before = {
    head: git(app, "rev-parse", "HEAD"),
    status: git(app, "status", "--porcelain"),
    index: git(app, "ls-files", "-s"),
  };
  expect(before.status).toContain(rel);
  const sheet = page.getByTestId("session-handoff");

  await test.step("Hand off: the review sheet lists the inspector step and its file", async () => {
    await expect(page.getByTestId("topbar-handoff")).toBeEnabled();
    await page.getByTestId("topbar-handoff").click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("handoff-step-1").getByRole("checkbox")).toBeChecked();
    await expect(sheet.getByTestId("handoff-files")).toContainText(rel);
    await sheet.getByLabel("Notes for the engineer").fill("Roomier primary button");
    await sheet.getByTestId("session-handoff-submit").click();
    await expect(sheet.getByTestId("session-handoff-result")).toBeVisible({ timeout: 120_000 });
    if (isWindows) {
      // execFile("gh") can't run a shell-script stub on Windows: nothing is pushed (#192).
      await expect(sheet.getByTestId("manual-steps")).toBeVisible();
    } else {
      await expect(sheet.getByTestId("pr-url")).toHaveAttribute("href", PR_URL);
    }
  });

  await test.step("the pushed branch holds the inspector edit and the draft PR was opened", async () => {
    const branches = git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").filter(Boolean);
    expect(branches).toHaveLength(1);
    const branch = branches[0]!;
    const repo = isWindows ? app : remote;
    if (isWindows) expect(git(remote, "branch", "--list", branch)).toBe("");
    expect(git(repo, "show", `${branch}:${rel}`)).toBe(edited.trimEnd());
    expect(git(repo, "rev-parse", `${branch}~1`)).toBe(before.head);
    if (!isWindows) {
      const calls = readFileSync(ghLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; body: string });
      expect(calls).toHaveLength(1);
      const { args, body } = calls[0]!;
      expect(args).toEqual(expect.arrayContaining(["pr", "create", "--draft", "--head", branch, "--base", "main"]));
      expect(body).toContain("Roomier primary button");
      expect(body).toContain(rel);
    }
  });

  await test.step("the working tree, HEAD, index and worktrees are unchanged", async () => {
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(git(app, "rev-parse", "HEAD")).toBe(before.head);
    expect(git(app, "status", "--porcelain")).toBe(before.status);
    expect(git(app, "ls-files", "-s")).toBe(before.index);
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

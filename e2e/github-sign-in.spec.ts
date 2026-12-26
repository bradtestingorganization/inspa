// Playwright project `github-sign-in` (derived from this file, see e2e/projects.mjs): a pull request from someone with
// no `gh` signed in and no git password, only Inspa's own GitHub sign-in, against the GitHub of fake-github.ts.
//   - Create PR says GitHub isn't connected; Connect GitHub shows a code; once it is typed, the pull request is made
//   - the branch is really pushed to a repository that asks for the token, and the token is in no reply and no git config
//   - Settings, LLM connectors and GitHub then says who is signed in, signs out, and connects again with a code
import { execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { startFakeGithub, TOKEN, USER_CODE, type FakeGithub } from "./fake-github.ts";
import { killTree, makeDemoCopy, openDesign, removeDir, startInspa } from "./helpers.js";

const REPO = "ana/private-notes";
let scratch = "";
let app = "";
let fake: FakeGithub | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "inspa-github-sign-in-")));
  fake = await startFakeGithub(scratch);
  app = makeDemoCopy(".e2e-github-sign-in-");
  const bare = join(fake.gitRoot, `${REPO}.git`);
  git(app, "push", "-q", "--force", bare, "main");
  git(app, "remote", "add", "origin", `https://github.com/${REPO}.git`);
  // A push to github.com goes to the fake one; the project still reads as github.com's.
  const gitConfig = join(scratch, "home-gitconfig");
  writeFileSync(gitConfig, `[user]\n\tname = Ana\n\temail = ana@inspa.invalid\n[url "${fake.url}/git/"]\n\tpushInsteadOf = https://github.com/\n`);
  const started = await startInspa(app, {
    INSPA_GITHUB_CLIENT_ID: "e2e-client-id",
    INSPA_GITHUB_API: `${fake.url}/api`,
    INSPA_CONFIG_DIR: join(scratch, "config"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GH_CONFIG_DIR: join(scratch, "no-gh"),
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
  });
  inspa = started.child;
  inspaUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  await fake?.close();
  if (app) await removeDir(app);
  if (scratch) await removeDir(scratch);
});

test("connect GitHub from Create PR, then sign out and in again from Settings", async ({ page, request }) => {
  test.setTimeout(120_000);
  const url = inspaUrl;
  const origin = new URL(url).origin;
  const call = async (path: string, data: unknown) => {
    const res = await request.fetch(new URL(path, url).toString(), { method: "POST", headers: { origin }, data, timeout: 0 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as { variants: Array<{ id: string }> };
  };
  const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };
  const made = await call("/api/variants", { prompt: "Louder header", context, n: 2 });
  await call("/api/variants/continue", { id: made.variants[1]!.id });

  const replies: Array<Promise<string>> = [];
  page.on("response", (res) => {
    if (new URL(res.url()).pathname.startsWith("/api/")) replies.push(res.text().catch(() => ""));
  });
  const shot = async (name: string) => {
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `${name}.png`) });
  };
  const checked = async (testId: string) => {
    const axe = await new AxeBuilder({ page }).include(`[data-testid="${testId}"]`).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  };

  await page.goto(url);
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-pr").click();
  const pop = page.getByTestId("handoff");
  await pop.getByTestId("handoff-pictures").uncheck();
  await pop.getByTestId("handoff-title").fill("A louder header");
  await pop.getByTestId("handoff-send").click();
  await expect(pop.getByRole("heading")).toHaveText("GitHub isn't connected", { timeout: 60_000 });
  await shot("create-pr-not-connected");
  await pop.getByTestId("handoff-connect").click();
  await expect(pop.getByTestId("handoff-code")).toHaveText(USER_CODE);
  await expect(pop.getByRole("link", { name: "Open GitHub" })).toHaveAttribute("href", `${fake!.url}/login/device`);
  await shot("create-pr-code");
  expect(fake!.pulls).toEqual([]);

  // The code is typed on GitHub: the pull request goes on by itself.
  fake!.entered = true;
  await expect(pop.getByRole("heading")).toHaveText("Pull request 1 is ready", { timeout: 60_000 });
  await shot("create-pr-ready");
  expect(fake!.pulls).toEqual([expect.objectContaining({ title: "A louder header", base: "main", draft: true })]);
  const branch = String(fake!.pulls[0]!.head);
  expect(git(join(fake!.gitRoot, `${REPO}.git`), "rev-parse", branch)).toBe(git(app, "rev-parse", branch));

  // Settings: who is signed in, sign out, and connect again.
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "Set up" }).click();
  const row = page.getByTestId("github");
  await expect(row).toContainText("Signed in as ana", { timeout: 30_000 });
  await shot("settings-connected");
  await row.getByRole("button", { name: "Sign out of GitHub" }).click();
  await expect(row).toHaveAttribute("data-state", "signed-out");
  fake!.entered = false;
  await row.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(row.getByTestId("github-code")).toHaveText(USER_CODE);
  await checked("github");
  await shot("settings-code");
  await row.getByRole("button", { name: "Cancel: GitHub" }).click();
  await expect(row.getByTestId("github-code")).toHaveCount(0);
  await row.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(row.getByTestId("github-code")).toHaveText(USER_CODE);
  fake!.entered = true;
  await expect(row).toContainText("Signed in as ana", { timeout: 30_000 });

  expect((await Promise.all(replies)).join("\n")).not.toContain(TOKEN);
  expect(readFileSync(join(app, ".git", "config"), "utf8")).not.toContain(TOKEN);
});

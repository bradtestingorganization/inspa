// Playwright project `review-comments` (derived from this file, see e2e/projects.mjs): what reviewers wrote on a design's
// pull request, in Chat, against the GitHub of fake-github.ts.
//   - a line above the messages says how many comments there are; the list has their words, page and line
//   - Ask to fix changes the design, and the fix is pushed to the same pull request's branch by itself
//   - a fix of an outsider's comment waits for Send to pull request
import { execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { startFakeGithub, type FakeGithub } from "./fake-github.ts";
import { killTree, makeDemoCopy, openDesign, removeDir, startInspa } from "./helpers.js";

const REPO = "ana/private-notes";
let scratch = "";
let app = "";
let fake: FakeGithub | undefined;
let inspa: ChildProcess | undefined;
let url = "";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const said = (login: string, body: string, authorAssociation = "MEMBER") => ({
  id: `${login}-1`,
  url: `https://github.com/${REPO}/pull/1#${login}`,
  body,
  isMinimized: false,
  authorAssociation,
  author: { login, __typename: "User" },
  createdAt: new Date(Date.now() - 60_000).toISOString(),
});
const thread = (id: string, path: string, line: number, ...nodes: unknown[]) => ({
  id,
  isResolved: false,
  path,
  line,
  originalLine: line,
  comments: { nodes },
});

test.beforeAll(async () => {
  test.setTimeout(120_000);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "inspa-review-comments-")));
  fake = await startFakeGithub(scratch);
  fake.entered = true;
  app = makeDemoCopy(".e2e-review-comments-");
  git(app, "push", "-q", "--force", join(fake.gitRoot, `${REPO}.git`), "main");
  git(app, "remote", "add", "origin", `https://github.com/${REPO}.git`);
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
  url = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  await fake?.close();
  if (app) await removeDir(app);
  if (scratch) await removeDir(scratch);
});

test("a comment on the pull request is fixed from Chat, and the pull request gets the fix", async ({ page, request }) => {
  test.setTimeout(180_000);
  const call = async (path: string, data: unknown) => {
    const res = await request.fetch(new URL(path, url).toString(), { method: "POST", headers: { origin: new URL(url).origin }, data, timeout: 0 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as { variants: Array<{ id: string }> };
  };
  const shot = async (name: string) => {
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `${name}.png`) });
  };
  const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };
  const made = await call("/api/variants", { prompt: "Louder header", context, n: 2 });
  await call("/api/variants/continue", { id: made.variants[1]!.id });

  await page.goto(url);
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-pr").click();
  const pop = page.getByTestId("handoff");
  await pop.getByTestId("handoff-pictures").uncheck();
  await pop.getByTestId("handoff-send").click();
  await pop.getByTestId("handoff-connect").click({ timeout: 60_000 });
  await expect(pop.getByRole("heading")).toHaveText("Pull request 1 is ready", { timeout: 60_000 });
  await page.keyboard.press("Escape");
  const branch = String(fake!.pulls[0]!.head);
  const pushed = () => git(join(fake!.gitRoot, `${REPO}.git`), "rev-parse", branch);
  const first = pushed();

  fake!.threads = [
    thread(
      "t-bo",
      "src/billing/InvoiceTable.tsx",
      14,
      said("bo", "This table feels cramped. Give the rows more room.<!-- hidden words -->"),
      said("cleo", "Agreed, `12px` would do:\n```suggestion\n<table style={{ padding: 12 }}>\n```"),
    ),
    thread("t-out", "src/settings/SettingsPage.tsx", 11, said("passerby", "The header could be darker.", "NONE")),
  ];
  const line = page.getByTestId("reviews-open");
  await expect(line).toHaveText("2 comments on pull request 1", { timeout: 60_000 });
  await shot("reviews-line");
  await line.click();
  const list = page.getByTestId("reviews");
  const bo = list.getByTestId("review").filter({ hasText: "cramped" });
  const out = list.getByTestId("review").filter({ hasText: "darker" });
  await expect(bo).toContainText("InvoiceTable.tsx, line 14");
  await expect(bo).not.toContainText("hidden words");
  await expect(out).toContainText("outside the project's team");
  await shot("reviews-list");
  const axe = await new AxeBuilder({ page }).include('[data-testid="reviews"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  await bo.getByTestId("review-fix").click();
  await expect(bo).toHaveAttribute("data-standing", "sent", { timeout: 60_000 });
  const second = pushed();
  expect(second).not.toBe(first);
  expect(git(join(fake!.gitRoot, `${REPO}.git`), "merge-base", first, second)).toBe(first);
  expect(fake!.pulls).toHaveLength(1);
  await shot("reviews-sent");

  await out.getByTestId("review-fix").click();
  await expect(out).toHaveAttribute("data-standing", "changed", { timeout: 60_000 });
  const send = list.getByRole("button", { name: "Send to pull request 1" });
  await expect(send).toBeVisible();
  expect(pushed()).toBe(second);
  await shot("reviews-waits");
  await send.click();
  await expect(out).toHaveAttribute("data-standing", "sent", { timeout: 60_000 });
  expect(pushed()).not.toBe(second);

  await bo.getByRole("button", { name: "Show in chat" }).click();
  await expect(page.getByTestId("chat-body")).toContainText("Fix bo's comment on");
  await expect(page.getByTestId("chat-body").locator("blockquote").first()).toContainText("cramped");
  await expect(line).toHaveText("No open comments on pull request 1");
  await shot("reviews-chat");
});

// Playwright project `github-publish` (derived from this file, see e2e/projects.mjs): a project Inspa started, only on
// this computer, goes to GitHub from the Export menu, against the GitHub of fake-github.ts.
//   - Put this project on GitHub asks for a name, says when it is taken, and signs in with a code when it has to
//   - the repository is private and has everything made so far, and the project here is on it
//   - the next change starts a design, and its pull request goes there
//   - in a design of any other project, Create a pull request does the same first, and stops at a file with keys in it
import { execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { startFakeGithub, TOKEN, USER_CODE, type FakeGithub } from "./fake-github.ts";
import { killTree, makeDemoCopy, openDesign, removeDir, seedWorkspace, startInspa } from "./helpers.js";

const TABLE = "src/billing/InvoiceTable.tsx";
let scratch = "";
let fake: FakeGithub | undefined;
const apps: string[] = [];
const running: ChildProcess[] = [];

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "inspa-github-publish-")));
  fake = await startFakeGithub(scratch);
});

/** Inspa on a copy of the demo with no remote, whose only commit is `commit`. */
async function open(commit: string, files: Record<string, string> = {}): Promise<{ app: string; url: string }> {
  const app = makeDemoCopy(".e2e-github-publish-");
  apps.push(app);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(app, file), text);
  git(app, "add", "-f", ".", ...Object.keys(files));
  git(app, "commit", "-q", "--amend", "--no-gpg-sign", "-m", commit);
  seedWorkspace(app);
  const gitConfig = join(scratch, "home-gitconfig");
  writeFileSync(gitConfig, `[user]\n\tname = Ana\n\temail = ana@inspa.invalid\n[url "${fake!.url}/git/"]\n\tpushInsteadOf = https://github.com/\n`);
  const started = await startInspa(app, {
    INSPA_GITHUB_CLIENT_ID: "e2e-client-id",
    INSPA_GITHUB_API: `${fake!.url}/api`,
    INSPA_CONFIG_DIR: join(scratch, "config"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GH_CONFIG_DIR: join(scratch, "no-gh"),
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
  });
  running.push(started.child);
  return { app, url: started.url };
}

/** One change to the table: two options, and `pick` is kept. */
async function change(request: APIRequestContext, url: string, prompt: string, pick: number): Promise<void> {
  const call = async (path: string, data: unknown) => {
    const res = await request.fetch(new URL(path, url).toString(), { method: "POST", headers: { origin: new URL(url).origin }, data, timeout: 0 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as { variants: Array<{ id: string }> };
  };
  const { variants } = await call("/api/variants", { prompt, context: { target: { file: TABLE, line: 14, component: "InvoiceTable" } }, n: 2 });
  await call("/api/variants/continue", { id: variants[pick]!.id });
}

test.afterAll(async () => {
  for (const child of running) await killTree(child);
  await fake?.close();
  for (const app of apps) await removeDir(app);
  if (scratch) await removeDir(scratch);
});

test("a project started here goes to GitHub, and the next change there as a pull request", async ({ page, request }) => {
  test.setTimeout(180_000);
  const { app, url } = await open("Start Ledgerly with Inspa");
  const shot = async (name: string) => {
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `${name}.png`) });
  };
  const checked = async (testId: string) => {
    const axe = await new AxeBuilder({ page }).include(`[data-testid="${testId}"]`).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  };

  await page.goto(url);
  await expect(page.locator('[data-frame="s1"] iframe')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await change(request, url, "Louder header", 0);
  await expect(page.getByTestId("editor-handoff-count")).toHaveText("1", { timeout: 60_000 });
  const made = readFileSync(join(app, TABLE), "utf8");
  expect(git(app, "status", "--porcelain")).toContain(TABLE);

  await page.getByTestId("editor-handoff").click();
  await expect(page.getByTestId("export-publish")).toBeVisible();
  await expect(page.getByTestId("export-pr")).toHaveCount(0);
  await checked("editor-export-pop");
  await shot("export-menu");
  await page.getByTestId("export-publish").click();
  const pop = page.getByTestId("handoff");
  await expect(pop.getByRole("heading")).toHaveText("This project isn't on GitHub yet");
  await expect(pop.getByTestId("publish-name")).toHaveValue(/^e2e-github-publish-/);
  await expect(pop.getByTestId("publish-private")).toBeChecked();
  await checked("handoff");
  await shot("publish-form");

  // Not signed in: a code, and it goes on by itself once that is typed. The first name is taken.
  await pop.getByTestId("publish-name").fill("private-notes");
  await pop.getByTestId("publish-go").click();
  await expect(pop.getByRole("heading")).toHaveText("GitHub isn't connected", { timeout: 30_000 });
  await pop.getByTestId("handoff-connect").click();
  await expect(pop.getByTestId("handoff-code")).toHaveText(USER_CODE);
  await shot("publish-code");
  expect(fake!.made).toEqual([]);
  fake!.entered = true;
  await expect(pop.getByRole("alert")).toContainText("already a project with that name", { timeout: 30_000 });
  await shot("publish-taken");
  expect(git(app, "remote")).toBe("");

  await pop.getByTestId("publish-name").fill("private-ledger");
  await pop.getByTestId("publish-go").click();
  await expect(pop.getByRole("heading")).toHaveText("Your project is on GitHub", { timeout: 30_000 });
  await expect(pop.getByTestId("publish-link")).toHaveValue("github.com/ana/private-ledger");
  await checked("handoff");
  await shot("publish-done");
  expect(fake!.made).toEqual([{ name: "private-ledger", private: true }]);
  const bare = join(fake!.gitRoot, "ana/private-ledger.git");
  expect(`${git(bare, "show", `main:${TABLE}`)}\n`).toBe(made);
  expect(git(app, "status", "--porcelain", "--", "src")).toBe("");
  expect(git(app, "rev-parse", "HEAD", "origin/main").split("\n")).toEqual(Array(2).fill(git(bare, "rev-parse", "main")));
  expect(readFileSync(join(app, ".git", "config"), "utf8")).not.toContain(TOKEN);

  // Closed: what is on GitHub is not a change any more, and the next one starts a design.
  await Promise.all([page.waitForEvent("load", { timeout: 10_000 }), page.keyboard.press("Escape")]);
  // The view is where it was, on the options, so the first page itself may be out of sight.
  await expect(page.locator('[data-frame="s1"]')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId("editor-handoff-count")).toHaveCount(0);
  await change(request, url, "Quieter header", 1);
  await expect(page.getByTestId("editor-handoff-count")).toHaveText("1", { timeout: 60_000 });
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(made);

  await page.getByTestId("editor-handoff").click();
  await expect(page.getByTestId("export-publish")).toHaveCount(0);
  await page.getByTestId("export-pr").click();
  await expect(pop).toContainText("into main on ana/private-ledger");
  await pop.getByTestId("handoff-pictures").uncheck();
  await pop.getByTestId("handoff-send").click();
  await expect(pop.getByRole("heading")).toHaveText("Pull request 1 is ready", { timeout: 60_000 });
  await shot("pull-request");
  const branch = String(fake!.pulls[0]!.head);
  expect(git(bare, "diff", "--name-only", "main", branch)).toBe(TABLE);
});

test("a design in a project that isn't on GitHub: the project goes there, then the pull request", async ({ page, request }) => {
  test.setTimeout(150_000);
  const { app, url } = await open("init", { ".env": "KEY=1\n" });
  await openDesign(url);
  await change(request, url, "Louder header", 0);
  writeFileSync(join(app, "mine.txt"), "not committed\n");
  await page.goto(url);
  await expect(page.getByTestId("editor-handoff-count")).toHaveText("1", { timeout: 60_000 });
  await page.getByTestId("editor-handoff").click();
  await expect(page.getByTestId("export-publish")).toHaveCount(0);
  await page.getByTestId("export-pr").click();
  const pop = page.getByTestId("handoff");
  await pop.getByTestId("publish-name").fill("private-shop");
  await pop.getByTestId("publish-go").click();
  await expect(pop.getByTestId("publish-secrets")).toHaveText(".env", { timeout: 30_000 });
  const axe = await new AxeBuilder({ page }).include('[data-testid="handoff"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "secrets.png") });
  expect(fake!.made.map((r) => r.name)).not.toContain("private-shop");
  await pop.getByTestId("publish-anyway").click();

  // The test before this one signed in, or this one does now.
  await expect(pop.getByTestId("handoff-send").or(pop.getByTestId("handoff-connect"))).toBeVisible({ timeout: 30_000 });
  fake!.entered = true;
  if (await pop.getByTestId("handoff-connect").isVisible()) await pop.getByTestId("handoff-connect").click();
  await expect(pop).toContainText("into main on ana/private-shop", { timeout: 30_000 });
  await pop.getByTestId("handoff-pictures").uncheck();
  await pop.getByTestId("handoff-send").click();
  await expect(pop.getByRole("heading")).toHaveText(/^Pull request \d+ is ready$/, { timeout: 60_000 });
  const bare = join(fake!.gitRoot, "ana/private-shop.git");
  expect(git(bare, "diff", "--name-only", "main", String(fake!.pulls.at(-1)!.head))).toBe(TABLE);
  // What the person has not committed is theirs.
  expect(git(bare, "ls-tree", "--name-only", "main")).not.toContain("mine.txt");
  expect(git(app, "status", "--porcelain")).toBe("?? mine.txt");
});

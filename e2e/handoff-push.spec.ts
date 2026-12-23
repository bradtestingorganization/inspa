// Playwright project `handoff-push` (derived from this file, see e2e/projects.mjs): the session hand-off's push-only
// mode (#1067; master doc › Terms › "I ship code", classic SH-17.push). On Ledgerly with the fake agent and a local bare remote: a step, Push (the branch is on the remote, no
// PR, the PR's page one click away), another step, Push again (one new commit on top, so an open PR picks it up; the
// session card has no changes left since the hand-off); starts `inspa` itself.
//
// The first test sends the requests itself; the second uses the Create PR pop-up.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, openDesign, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let bare = "";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-handoff-push-");
  bare = `${tmp}-remote.git`; // outside the copy: a session's steps snapshot its untracked files
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  git(tmp, "remote", "add", "origin", bare);
  git(tmp, "push", "-q", "-u", "origin", "main");
  // No GitHub login, whatever this computer has.
  const started = await startInspa(tmp, { GH_CONFIG_DIR: `${tmp}-remote.git/no-gh`, GH_TOKEN: "", GITHUB_TOKEN: "" });
  inspa = started.child;
  inspaUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  if (bare) await removeDir(bare);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Reply {
  status: number;
  body: Record<string, unknown>;
}
const call = (page: Page, method: string, path: string, body?: unknown): Promise<Reply> =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p, { method: m, ...(b === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(b) }) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    [method, path, body] as const,
  );

/** One step: ×2 on the table header with the fake agent, then keep option `pick` (0 = A). */
async function makeStep(page: Page, prompt: string, pick: number): Promise<void> {
  const context = { target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" } };
  const made = await call(page, "POST", "/api/variants", { prompt, context, n: 2 });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const variants = (made.body as { variants: Array<{ id: string }> }).variants;
  const kept = await call(page, "POST", "/api/variants/continue", { id: variants[pick]!.id });
  expect(kept.status, JSON.stringify(kept.body)).toBe(200);
}

interface Card {
  current?: boolean;
  status: string;
  branch?: string;
  changedSinceHandoff: boolean;
  changesSinceHandoff: number;
}
async function currentCard(page: Page): Promise<Card> {
  const r = await call(page, "GET", "/api/session/overview");
  expect(r.status).toBe(200);
  const sessions = r.body["sessions"] as Card[];
  return sessions.find((s) => s.current) ?? sessions[0]!;
}

test("Push puts the session's branch on the remote with no PR; a second Push adds one commit on top", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(inspaUrl);

  await test.step("a step, then Push: the branch is on the remote, pushed: true, the PR's title and body to hand", async () => {
    await makeStep(page, "Bolder header", 1);
    const r = await call(page, "POST", "/api/session/handoff", { push: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const handoff = r.body["handoff"] as Record<string, unknown>;
    expect(handoff["manualReason"], String(handoff["manualDetails"] ?? "")).toBeUndefined();
    expect(handoff).toMatchObject({ pushed: true, prUrl: null });
    expect(typeof handoff["prTitle"]).toBe("string");
    expect(String(handoff["prBody"])).toContain("## Steps");
    const branch = String(handoff["branch"]);
    expect(r.body["kept"]).toBe(branch);
    expect(git(bare, "rev-parse", `refs/heads/${branch}`)).toBe(git(tmp, "rev-parse", branch));
    const card = await currentCard(page);
    expect(card).toMatchObject({ status: "handed-off", branch, changesSinceHandoff: 0 });
  });

  await test.step("another step, then Push again: one new commit on what was pushed, nothing left since the hand-off", async () => {
    const before = await currentCard(page);
    const branch = before.branch!;
    const first = git(bare, "rev-parse", `refs/heads/${branch}`);
    await makeStep(page, "Quieter header", 0);
    expect((await currentCard(page)).changesSinceHandoff).toBe(1);
    const r = await call(page, "POST", "/api/session/handoff", { push: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body["handoff"]).toMatchObject({ pushed: true });
    const tip = git(bare, "rev-parse", `refs/heads/${branch}`);
    expect(tip).not.toBe(first);
    expect(git(bare, "rev-parse", `${tip}^`)).toBe(first);
    expect(await currentCard(page)).toMatchObject({ changedSinceHandoff: false, changesSinceHandoff: 0 });
  });
});

// The Create PR pop-up with GitHub not connected (`gh` is missing or, with an empty config folder, signed out): the form
// says where it goes, nothing is pushed and the pop-up says so, the changes can be saved as a patch, and Only push the
// branch pushes it. The remote reads as GitHub's and pushes to the local bare one.
test("Create PR: what is in it, GitHub not connected, the patch, then only the branch", async ({ page }) => {
  test.setTimeout(300_000);
  git(tmp, "remote", "set-url", "origin", "https://github.com/acme/ledgerly.git");
  git(tmp, "remote", "set-url", "--push", "origin", bare);
  await page.goto(inspaUrl);
  await makeStep(page, "Louder header", 1);
  const refs = () => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
  const before = refs();
  await page.reload();
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-pr").click();
  const pop = page.getByTestId("handoff");
  await expect(pop.getByRole("heading")).toHaveText("Create a pull request", { timeout: 30_000 });
  await expect(pop).toContainText("into main on acme/ledgerly");
  await expect(pop.getByTestId("handoff-change").last()).toContainText("Louder header");
  await pop.getByTestId("handoff-pictures").uncheck();
  await pop.getByTestId("handoff-title").fill("A louder header");
  await pop.getByTestId("handoff-title").press("Enter");

  await expect(pop.getByRole("heading")).toHaveText("GitHub isn't connected", { timeout: 60_000 });
  await expect(pop).toContainText("Nothing has been sent.");
  expect(refs()).toBe(before);
  // Closing and opening it again shows the same screen; focus goes back to the button in between.
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(page.getByTestId("editor-handoff")).toBeFocused();
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-pr").click();
  await expect(pop.getByRole("heading")).toHaveText("GitHub isn't connected", { timeout: 30_000 });
  const axe = await new AxeBuilder({ page }).include('[data-testid="handoff"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  const saved = page.waitForEvent("download");
  await pop.getByTestId("handoff-save").click();
  expect(readFileSync(await (await saved).path(), "utf8")).toContain("InvoiceTable.tsx");

  await pop.getByTestId("handoff-push").click();
  await expect(pop.getByRole("heading")).toHaveText("Your branch is pushed", { timeout: 60_000 });
  const { branch } = await currentCard(page);
  await expect(pop).toContainText(branch!);
  expect(git(bare, "rev-parse", `refs/heads/${branch!}`)).toBe(git(tmp, "rev-parse", branch!));
});

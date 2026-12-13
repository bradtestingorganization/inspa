// Playwright project `handoff-push` (derived from this file, see e2e/projects.mjs): the session hand-off's push-only
// mode (#1067; master doc › Terms › "I ship code", Decisions › "Send to dev": Push beside Open pull request; classic
// SH-17.push). On Ledgerly with the fake agent and a local bare remote: a step, Push (the branch is on the remote, no
// PR, the PR's page one click away), another step, Push again (one new commit on top, so an open PR picks it up; the
// session card has no changes left since the hand-off); starts `inspa` itself.
//
// The UI's Push button is the drafts lane's (PeopleIsland / HandoffSheet); this spec sends the requests from the
// editor's own page, as it will.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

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
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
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

// #722 acceptance 3 (drafts lane): with "I ship code" on, the Send to dev sheet says Open pull request and has Push
// beside it; Push puts the branch on the remote, opens no pull request and says "Branch pushed", the request one click
// away. Without "I ship code" there is no Push and no git word on the sheet.
test("the sheet's Push button (I ship code) pushes the branch and leaves the pull request one click away", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(inspaUrl);
  await makeStep(page, "Louder header", 1);

  await test.step("without I ship code: Send to dev, no Push", async () => {
    await page.reload();
    await page.getByTestId("editor-handoff").click();
    const sheet = page.getByTestId("sheet-send");
    await expect(sheet.getByTestId("handoff-send")).toHaveText("Send to dev", { timeout: 30_000 });
    await expect(sheet.getByTestId("handoff-push")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });

  await test.step("with I ship code: Open pull request and Push; Push says Branch pushed", async () => {
    await page.evaluate(() => localStorage.setItem("inspa.editor.shipCode", "1"));
    await page.reload();
    await page.getByTestId("editor-handoff").click();
    const sheet = page.getByTestId("sheet-send");
    await expect(sheet.getByTestId("handoff-send")).toHaveText("Open pull request", { timeout: 30_000 });
    const push = sheet.getByTestId("handoff-push");
    await expect(push).toHaveText("Push");
    if (process.env.INSPA_SHOTS) await sheet.screenshot({ path: `${process.env.INSPA_SHOTS}/722-push-sheet.png` });
    await push.click();
    const result = sheet.getByTestId("handoff-result");
    await expect(result).toContainText("Branch pushed", { timeout: 60_000 });
    if (process.env.INSPA_SHOTS) await sheet.screenshot({ path: `${process.env.INSPA_SHOTS}/722-push-done.png` });
    // The branch the sheet names is on the remote at the session's tip, and the session has nothing left to send.
    const card = await currentCard(page);
    expect(card).toMatchObject({ status: "handed-off", changesSinceHandoff: 0 });
    await expect(result).toContainText(card.branch!);
    expect(git(bare, "rev-parse", `refs/heads/${card.branch!}`)).toBe(git(tmp, "rev-parse", card.branch!));
    await expect(sheet.getByText(/pull request opened/i)).toHaveCount(0);
  });
});

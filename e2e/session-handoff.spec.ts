// Playwright project `session-handoff` (derived from this file, see e2e/projects.mjs): 2 prompts → top-bar Hand off → one branch with both edits (#221); starts `inspa` itself
//
// E2E for the session handoff (#221), with the fake agent: 2 prompts on 2 elements →
// top-bar Hand off → review sheet → Hand off → one `inspa/<session>` branch containing
// both edits, and the working tree, HEAD and index exactly as they were.
//
// Before handing off, the sheet's design check (#452) lists the fake edit's raw hex colour.
//
// The demo copy has no git remote, so the handoff stops at the manual steps (no push, no `gh`).
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, reloadFrame, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-session-handoff-");
  const started = await startInspa(app, {}, { screenshots: true });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/**
 * Prompt on `target` and wait for its edit in the app. `held`: the run is held for approval (Visual only, #239: it
 * changes behaviour) with the files left as they were; approve it through `/api/runs/approve` (#142) so it lands.
 */
async function promptOn(page: Page, target: ReturnType<ReturnType<Page["frameLocator"]>["getByRole"]>, component: string, prompt: string, opts: { held?: boolean } = {}) {
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText(`<${component}>`, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel("Describe the change").fill(prompt);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  if (opts.held) {
    const held = await page.evaluate(async () => ((await (await fetch("/api/runs/held")).json()) as { runs: Array<{ id: string; prompt: string; reasons: string[] }> }).runs);
    expect(held).toEqual([expect.objectContaining({ prompt, reasons: ["behaviour"] })]);
    const approved = await page.evaluate(async (id) => {
      const res = await fetch("/api/runs/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
      return { status: res.status, body: (await res.json()) as { ok?: boolean } };
    }, held[0]!.id);
    expect(approved).toMatchObject({ status: 200, body: { ok: true } });
    // The editor has no approve control yet, so it does not know a step landed: reload it to read the session again.
    await page.reload();
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  }
  // The file is already edited (asserted on disk below); the preview picks it up via Vite HMR. Under
  // load on a shared CI machine that update was sometimes missed (#294: received null), so poll for
  // the attribute and, if it hasn't arrived, reload the app iframe so it renders the edited file.
  await expect(async () => {
    try {
      await expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 15_000 });
    } catch (err) {
      await reloadFrame(page);
      throw err;
    }
  }).toPass({ timeout: 60_000 });
}

test("2 prompts → Hand off → one branch with both edits; working tree unchanged", async ({ page }) => {
  test.setTimeout(180_000);
  const tableRel = "src/billing/InvoiceTable.tsx";
  const headerRel = "src/layout/PageHeader.tsx";
  const frame = page.frameLocator('iframe[title="Your app"]');

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  await expect(page.getByTestId("topbar-handoff")).toBeDisabled();

  await promptOn(page, frame.getByRole("columnheader", { name: "Customer" }), "InvoiceTable", "Bolder header");
  // #239: `fake:sort` also adds a sort to the header's file, so this step is a behaviour change and the first is visual.
  // Visual only is on by default, so it is held for approval first; approved, it lands as step 2.
  await promptOn(page, frame.getByRole("heading", { level: 1 }), "PageHeader", "Make the title pop fake:sort", { held: true });

  const files = { table: readFileSync(join(app, tableRel), "utf8"), header: readFileSync(join(app, headerRel), "utf8") };
  expect(files.table).toContain('data-inspa-edit="a"');
  expect(files.header).toContain('data-inspa-edit="a"');
  expect(files.header).toContain("const fakeOverdueFirst = ");
  const before = {
    head: git(app, "rev-parse", "HEAD"),
    status: git(app, "status", "--porcelain"),
    index: git(app, "ls-files", "-s"),
  };

  await test.step("pin a designer note to the heading with the Note tool (#290, #299)", async () => {
    const heading = frame.getByRole("heading", { level: 1 });
    await page.getByTestId("note-tool").click();
    await expect(page.getByTestId("note-tool")).toHaveAttribute("aria-pressed", "true");
    const section = page.getByTestId("notes-section");
    await expect(async () => {
      await heading.click();
      await expect(section).toContainText("Note on PageHeader", { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await page.getByTestId("note-draft").getByLabel("Note text").fill("Kept the title at 28px to match the table");
    await page.getByTestId("note-draft").getByRole("button", { name: "Add note" }).click();
    await expect(section.getByTestId("note-1")).toContainText("Kept the title at 28px to match the table");
    await expect(page.getByTestId("note-tool")).toHaveAttribute("aria-pressed", "false");
    // The numbered marker sits on the heading in the app.
    const marker = frame.locator('[data-inspa-overlay="note-marker"][data-note-n="1"]');
    await expect(marker).toBeVisible({ timeout: 10_000 });
    await expect(marker).toHaveText("1");
    // Stored on the server, with the element's stamp and the page.
    const stored = await page.evaluate(async () => (await (await fetch("/api/session/notes")).json()) as { notes: Array<{ src: string; route?: string }> });
    expect(stored.notes).toHaveLength(1);
    expect(stored.notes[0]!.src).toBe(await heading.getAttribute("data-inspa-src"));
    expect(stored.notes[0]!.route).toBe(await page.getByTestId("current-route").textContent());
  });

  const sheet = page.getByTestId("session-handoff");
  await test.step("the sheet's design check (#452) shows the fake edit's raw hex; clicking it selects the element", async () => {
    await page.getByTestId("topbar-handoff").click();
    await expect(sheet).toBeVisible();
    const check = sheet.getByTestId("handoff-check");
    await expect(check.getByTestId("handoff-check-summary")).toContainText("off-system value", { timeout: 30_000 });
    const finding = check.locator("li", { hasText: tableRel });
    await expect(finding).toContainText("#fde68a");
    // Unticking the table's step re-runs the check without its finding.
    await sheet.getByTestId("handoff-step-1").getByRole("checkbox").uncheck();
    await expect(check.locator("li", { hasText: tableRel })).toHaveCount(0, { timeout: 30_000 });
    await sheet.getByTestId("handoff-step-1").getByRole("checkbox").check();
    await expect(finding).toBeVisible({ timeout: 30_000 });
    // The heading was the last thing clicked; the finding selects the table's header cell.
    await finding.getByRole("button").click();
    await expect(sheet).toBeHidden();
    const path = page.getByTestId("layer-breadcrumbs"); // in the breadcrumb's selection menu (ui-revamp §10.1)
    await expect(path).toContainText("InvoiceTable", { timeout: 10_000 });
    await expect(path).toContainText("Customer");
  });

  await test.step("the review sheet lists both steps, ticked, and both files", async () => {
    await page.getByTestId("topbar-handoff").click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("handoff-step-1")).toContainText("Bolder header");
    await expect(sheet.getByTestId("handoff-step-2")).toContainText("Make the title pop");
    for (const n of [1, 2]) await expect(sheet.getByTestId(`handoff-step-${n}`).getByRole("checkbox")).toBeChecked();
    await expect(sheet.getByTestId("handoff-files")).toContainText(tableRel);
    await expect(sheet.getByTestId("handoff-files")).toContainText(headerRel);
    await expect(sheet.getByTestId("handoff-note-1")).toContainText("Kept the title at 28px");
    await expect(sheet.getByTestId("handoff-note-1").getByRole("checkbox")).toBeChecked();
  });

  await test.step("Hand off → manual steps (no remote) and one branch with both edits", async () => {
    await sheet.getByLabel("Notes for the engineer").fill("Two small polish steps");
    await sheet.getByTestId("session-handoff-submit").click();
    await expect(sheet.getByTestId("manual-steps")).toBeVisible({ timeout: 120_000 });
    await expect(sheet.getByTestId("manual-reason")).toContainText('No "origin" remote');
    await expect(sheet.getByTestId("manual-steps")).toContainText("Two small polish steps");
    // The PR body carries the pinned note (#290).
    await expect(sheet.getByTestId("manual-steps")).toContainText("## Designer notes");
    await expect(sheet.getByTestId("manual-steps")).toContainText("Kept the title at 28px to match the table");
    // Visual only (#239): the sort step is marked "Behaviour change", with a line at the top; the table's step is not.
    const body = (await sheet.getByTestId("manual-steps").textContent()) ?? "";
    expect(body).toContain("**Behaviour change** in 1 of 2 steps");
    expect(body).toMatch(/2\. Make the title pop fake:sort\s+- \*\*Behaviour change\*\*: src\/layout\/PageHeader\.tsx: sorting\/logic: /);
    expect(body).toMatch(/1\. Bolder header\s+- Element:/);
    expect(body.match(/- \*\*Behaviour change\*\*/g)).toHaveLength(1);
    // Before (a dev server on the base) / after (the live app) screenshots were taken.
    await expect(sheet.getByTestId("screenshots-skipped")).toHaveCount(0);
    await expect(sheet.getByTestId("manual-steps")).toContainText("shot-1-before.png");
    // #1510: the result ends in the PR status card. No remote here, so no PR can be read: it says so plainly, with no error.
    const prCard = sheet.getByTestId("session-handoff-result").getByTestId("pr-status-card");
    await expect(prCard.getByTestId("pr-status-state")).toHaveText("Handed off");
    await expect(prCard.getByTestId("session-branch")).toContainText("inspa/");
    await expect(prCard.getByTestId("pr-status-unavailable")).toHaveText("Status unavailable", { timeout: 30_000 });
    await expect(prCard.getByRole("button", { name: "Refresh" })).toBeEnabled();

    const branches = git(app, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").filter(Boolean);
    expect(branches).toEqual(["inspa/design-session"]);
    expect(git(app, "show", `inspa/design-session:${tableRel}`)).toBe(files.table.trimEnd());
    expect(git(app, "show", `inspa/design-session:${headerRel}`)).toBe(files.header.trimEnd());
    // The branch sits on the baseline commit.
    expect(git(app, "rev-parse", "inspa/design-session~1")).toBe(before.head);
  });

  await test.step("the working tree, HEAD, index and worktrees are unchanged", async () => {
    expect(readFileSync(join(app, tableRel), "utf8")).toBe(files.table);
    expect(readFileSync(join(app, headerRel), "utf8")).toBe(files.header);
    expect(git(app, "rev-parse", "HEAD")).toBe(before.head);
    expect(git(app, "status", "--porcelain")).toBe(before.status);
    expect(git(app, "ls-files", "-s")).toBe(before.index);
    // The base preview's worktree is gone.
    expect(git(app, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

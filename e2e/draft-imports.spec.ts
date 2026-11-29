// Playwright project `draft-imports` (derived from this file, see e2e/projects.mjs): the draft import boundary (#392): a component proposal whose draft imports a package the app doesn't declare shows the warning in its Design panel, with file:line where file paths are shown and the plain sentence only where they aren't; a clean proposal shows none; starts `inspa` itself
//
// E2E for the draft import rule (#392; master doc › MODE-Drafts, "Rules that keep drafts honest"),
// on a throwaway copy of examples/ledgerly, no agent:
//   - Make component as a proposal (`POST /api/proposals`) on the Due cell: a clean proposal, so its
//     Design panel on the canvas has no warning;
//   - a file in its draft folder then imports `left-pad`, which the app's package.json doesn't declare:
//     `GET /api/proposals` carries `draftImports`, and the panel shows the plain sentence and the
//     `inspa/drafts/due-cell/Extra.tsx:1 left-pad (...)` line;
//   - at the depth that hides file paths the panel shows the sentence only.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const SENTENCE = "This draft uses something the app doesn't have.";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-imports-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const api = (page: Page, path: string, body?: unknown) =>
  page.evaluate(
    async ({ path, body }) => {
      const res = await fetch(
        path,
        body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
    { path, body },
  );

const openPanel = async (page: Page) => {
  const sheet = page.getByTestId("proposal-sheet");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const body = sheet.locator(".ip-proposal-body");
  await body.dispatchEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1 });
  await body.dispatchEvent("pointerup", { button: 0, isPrimary: true, pointerId: 1 });
  const panel = page.getByTestId("proposal-panel");
  await expect(panel).toBeVisible();
  return panel;
};

test("draft imports: a proposal's panel warns when its draft imports something the app doesn't have", async ({ page }) => {
  test.setTimeout(180_000);
  const table = readFileSync(join(app, "src", "billing", "InvoiceTable.tsx"), "utf8").split("\n");
  const row = table.findIndex((l) => l.includes("<td>{formatDue(inv.due)}</td>"));
  expect(row).toBeGreaterThanOrEqual(0);
  const src = `src/billing/InvoiceTable.tsx:${row + 1}:${table[row]!.indexOf("<td>") + 1}`;

  await test.step("Make component as a proposal: clean, so no warning", async () => {
    await page.addInitScript(() => localStorage.setItem("inspa:depth", "pro"));
    await page.goto(inspaUrl);
    const made = await api(page, "/api/proposals", { src, name: "DueCell" });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).not.toHaveProperty("draftImports");
    await page.reload();
    const panel = await openPanel(page);
    await expect(panel.getByTestId("proposal-draft-imports")).toHaveCount(0);
  });

  await test.step("the draft imports left-pad: the panel shows the sentence and file:line", async () => {
    mkdirSync(join(app, "inspa", "drafts", "due-cell"), { recursive: true });
    writeFileSync(join(app, "inspa", "drafts", "due-cell", "Extra.tsx"), 'import pad from "left-pad";\nexport const padded = pad;\n');
    const listed = await api(page, "/api/proposals");
    const due = (listed.body.proposals as Array<Record<string, unknown>>).find((p) => p.name === "DueCell");
    expect((due?.draftImports as { sentence: string }).sentence).toBe(SENTENCE);
    await page.reload();
    const note = (await openPanel(page)).getByTestId("proposal-draft-imports");
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute("role", "alert");
    await expect(note).toContainText(SENTENCE);
    await expect(note.locator("li code")).toHaveText([/^inspa\/drafts\/due-cell\/Extra\.tsx:1 left-pad \(draft-imports-outside/]);
    await page.screenshot({ path: test.info().outputPath("draft-imports-paths.png") });
  });

  await test.step("where file paths are hidden: the plain sentence only", async () => {
    await page.evaluate(() => localStorage.setItem("inspa:depth", "simple"));
    await page.addInitScript(() => localStorage.setItem("inspa:depth", "simple"));
    await page.reload();
    const note = (await openPanel(page)).getByTestId("proposal-draft-imports");
    await expect(note).toHaveText(SENTENCE);
    await expect(note.locator("li")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("draft-imports-sentence.png") });
  });
});

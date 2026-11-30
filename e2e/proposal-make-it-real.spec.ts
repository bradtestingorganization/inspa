// Playwright project `proposal-make-it-real` (derived from this file, see e2e/projects.mjs): a component proposal's Design panel says Make it real, never the retired Promote or Scratch (master doc › Terms), and Make it real writes the component into the app; starts `inspa` itself
//
// E2E for #315 (master doc › Terms: "Retired terms: Promote (Make it real), Scratch (Draft)"), on a throwaway
// copy of examples/ledgerly, no agent:
//   - Make component as a proposal (`POST /api/proposals`) on the Due cell; its sheet's Design panel says
//     "Make it real writes <target>", "Make it real…" and "Nothing in your repo changes until Make it real.";
//   - "Make it real…" shows the confirmation titled "Make it real" with a "Make it real" button;
//   - that button writes the proposal's component into the app and closes the panel;
//   - no word in the panel says Promote or Scratch at any point.
// INSPA_POLISH=1 also records a video; INSPA_POLISH_DSF=2 and INSPA_POLISH_REDUCED=1 vary the screenshots.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: Number(process.env.INSPA_POLISH_DSF ?? 1),
  ...(process.env.INSPA_POLISH_REDUCED ? { reducedMotion: "reduce" as const } : {}),
  ...(process.env.INSPA_POLISH ? { video: { mode: "on" as const, size: { width: 1440, height: 900 } } } : {}),
});

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-proposal-make-it-real-");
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

const openPanel = async (page: Page): Promise<Locator> => {
  const sheet = page.getByTestId("proposal-sheet");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const body = sheet.locator(".ip-proposal-body");
  await body.dispatchEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1 });
  await body.dispatchEvent("pointerup", { button: 0, isPrimary: true, pointerId: 1 });
  const panel = page.getByTestId("proposal-panel");
  await expect(panel).toBeVisible();
  return panel;
};

const shot = (page: Page, name: string) => {
  const dsf = process.env.INSPA_POLISH_DSF ?? "1";
  const rm = process.env.INSPA_POLISH_REDUCED ? "-reduced" : "";
  return page.screenshot({ path: test.info().outputPath(`${name}@${dsf}x${rm}.png`) });
};

test("a proposal's panel says Make it real, and Make it real writes the component into the app", async ({ page }) => {
  test.setTimeout(180_000);
  const table = readFileSync(join(app, "src", "billing", "InvoiceTable.tsx"), "utf8").split("\n");
  const row = table.findIndex((l) => l.includes("<td>{formatDue(inv.due)}</td>"));
  expect(row).toBeGreaterThanOrEqual(0);
  const src = `src/billing/InvoiceTable.tsx:${row + 1}:${table[row]!.indexOf("<td>") + 1}`;

  await page.addInitScript(() => localStorage.setItem("inspa:depth", "pro"));
  await page.goto(inspaUrl);
  const made = await api(page, "/api/proposals", { src, name: "DueCell" });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const listed = await api(page, "/api/proposals");
  const due = (listed.body.proposals as Array<Record<string, unknown>>).find((p) => p.name === "DueCell");
  const target = String(due?.target ?? "");
  expect(target).toMatch(/DueCell\.tsx$/);
  expect(existsSync(join(app, target)), "nothing is written before Make it real").toBe(false);

  let panel: Locator;
  await test.step("the Design panel says Make it real", async () => {
    await page.reload();
    panel = await openPanel(page);
    await expect(panel).toContainText(`Make it real writes ${target}`);
    await expect(panel.getByTestId("proposal-promote")).toHaveText("Make it real…");
    await expect(panel).toContainText("Nothing in your repo changes until Make it real.");
    await expect(panel).not.toContainText(/Promot|Scratch/);
    await shot(page, "panel");
  });

  await test.step("Make it real… asks to confirm, under the title Make it real", async () => {
    await panel.getByTestId("proposal-promote").click();
    const matches = panel.getByTestId("proposal-matches");
    await expect(matches.locator(".ip-cp-title")).toHaveText("Make it real");
    await expect(panel.getByTestId("proposal-promote-confirm")).toHaveText(/^Make it real( and swap \d+ spots)?$/);
    await expect(panel).not.toContainText(/Promot|Scratch/);
    await shot(page, "confirm");
  });

  await test.step("Make it real writes the component into the app and closes the panel", async () => {
    await panel.getByTestId("proposal-promote-confirm").click();
    await expect(page.getByTestId("proposal-panel")).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => existsSync(join(app, target)), { timeout: 30_000 }).toBe(true);
    expect(readFileSync(join(app, target), "utf8")).toContain("DueCell");
    await shot(page, "after");
  });
});

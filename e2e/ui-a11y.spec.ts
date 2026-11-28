// Revamp guard (#952, rule 5 of #894 "axe a11y stays green"): axe-core scans the Inspa workspace UI
// itself, with the fake agent on a throwaway copy of examples/ledgerly, in five states: the canvas home
// view, the edit view with an element selected and the Inspector open, History with one step, the variant
// board after Create 3, and the command palette open.
//
// It fails on `serious` and `critical` violations. The ones that were already on main when this guard
// landed are listed in e2e/ui-a11y.allow.json (rule id + selector + reason + bug ticket); every other one
// fails. Fix entries away; never add one without a ticket (https://inspa.app/docs/testing.html).
//
// Only the Inspa UI is scanned: every <iframe> (the app frame `iframe[title="Your app"]`, canvas screens,
// the board's Original and option previews) renders the user's app, not ours, so it is excluded.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

interface Allowed {
  rule: string;
  selector: string;
  reason: string;
  ticket: string;
}

const allowlist: Allowed[] = JSON.parse(readFileSync(new URL("./ui-a11y.allow.json", import.meta.url), "utf8")).allow;
const used = new Set<Allowed>();

let tmp = "";
let inspa: ChildProcess | undefined;
let homeUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-ui-a11y-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  homeUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

/** Scan the page (minus every iframe) and fail (softly: every view still runs and reports) on serious/critical violations not in the allowlist. */
async function scan(page: Page, view: string): Promise<void> {
  const results = await new AxeBuilder({ page }).exclude("iframe").analyze();
  const problems: string[] = [];
  for (const v of results.violations) {
    if (v.impact !== "serious" && v.impact !== "critical") continue;
    for (const node of v.nodes) {
      const selector = node.target.map(String).join(" ");
      const allowed = allowlist.find((a) => a.rule === v.id && a.selector === selector);
      if (allowed) {
        used.add(allowed);
        continue;
      }
      problems.push(`[${v.impact}] ${v.id} at ${selector}\n    ${v.help} (${v.helpUrl})\n    ${node.failureSummary?.replace(/\n/g, "\n    ") ?? ""}`);
    }
  }
  await test.info().attach(`axe-${view}.json`, { body: JSON.stringify(results.violations, null, 2), contentType: "application/json" });
  expect.soft(problems, `axe found new serious/critical violations in the ${view} view (fix them; see https://inspa.app/docs/testing.html (ui-a11y)):\n${problems.join("\n")}`).toEqual([]);
}

test("axe: canvas, edit view + Inspector, History, variant board, command palette", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const status = page.locator('[role="status"][data-state]').first();

  await test.step("canvas home view", async () => {
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("canvas-screen")).toHaveCount(1);
    await scan(page, "canvas");
  });

  await test.step("edit view: an element selected, Inspector open", async () => {
    await page.getByTestId("canvas-screen").first().locator(".ip-screen-shield").dblclick();
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 60_000);
    await selectInApp(page, target, "<InvoiceTable>");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("InvoiceTable.tsx", { timeout: 10_000 });
    await scan(page, "edit");
  });

  await test.step("History with one step", async () => {
    await page.getByRole("tab", { name: "Changes" }).click();
    await page.getByLabel("Describe the change").fill("make the table stand out");
    await page.getByLabel("Describe the change").press("ControlOrMeta+Enter");
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await page.getByRole("tab", { name: "Changes" }).click();
    await expect(page.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
    await scan(page, "history");
  });

  await test.step("variant board after Create 3", async () => {
    await page.getByRole("tab", { name: "Changes" }).click();
    await selectInApp(page, target, "<InvoiceTable>");
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    // The options are live frames on the canvas above the screen (no board view): scan once all three are ready.
    const options = page.getByTestId("canvas-option");
    await expect(options).toHaveCount(3, { timeout: 10_000 });
    for (const l of ["A", "B", "C"]) await expect(page.locator(`[data-testid="canvas-option"][data-letter="${l}"]`)).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
    await scan(page, "board");
  });

  await test.step("command palette open", async () => {
    await page.getByTestId("session-name").click();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await scan(page, "palette");
  });

  // A stale entry (its violation is fixed) must be removed from the allowlist, so it can't hide a regression.
  const stale = allowlist.filter((a) => !used.has(a));
  expect(stale.map((a) => `${a.rule} at ${a.selector} (${a.ticket})`), "allowlist entries that no longer match: delete them from e2e/ui-a11y.allow.json").toEqual([]);
});

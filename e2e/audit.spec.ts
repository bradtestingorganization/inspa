// Playwright project `audit` (derived from this file, see e2e/projects.mjs): page audit (#351): a hard-coded colour in a temp copy → Audit lists it with file:line → click selects it; starts `inspa` itself
//
// E2E for the page audit (#351), with the fake agent: a throwaway copy of the demo gets one hard-coded
// colour (the page title's), the canvas toolbar's Audit lists it under "Off-token colour" with its
// `file:line` and the nearest token, hovering outlines it, clicking selects it (Inspector on it), and
// ⌘K "Audit this page" toggles the panel; an inline-style-only hot reload re-runs the open audit.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-audit-");
  const file = join(tmp, HEADER);
  const src = readFileSync(file, "utf8");
  const tagged = src.replace('<h1 className="page-header__title">', '<h1 className="page-header__title" style={{ color: "#c0392b" }}>');
  expect(tagged).not.toBe(src);
  writeFileSync(file, tagged);
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("Audit lists the hard-coded colour with file:line; clicking it selects the element", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const audit = page.getByTestId("page-audit");
  const colours = audit.getByRole("region", { name: "Off-token colour" });
  const row = colours.getByTestId("audit-finding").filter({ hasText: "src/layout/PageHeader.tsx:14" });

  await test.step("open the audit from the canvas toolbar", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await menuClick(page.getByTestId("audit-toggle"));
    await expect(audit).toBeVisible();
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    await expect(row).toContainText("color: rgb(192, 57, 43)");
    await expect(row).toContainText("<PageHeader>");
    await expect(row).toContainText(/→ --color-[\w-]+ \(Δ\d+ off\)/);
    await expect(audit.getByTestId("audit-summary")).toContainText(/\d+ off-system values? in \d+ components?/);
  });

  await test.step("hover outlines it, click selects it and opens the Inspector on it", async () => {
    await row.hover();
    await expect(frame.locator('[data-inspa-overlay="highlight"]')).toBeVisible();
    await row.click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector.getByTestId("inspector-target")).toContainText("PageHeader.tsx", { timeout: 10_000 });
  });

  await test.step("⌘K → Close the page audit / Audit this page", async () => {
    await menuClick(page.getByTestId("audit-toggle"));
    await expect(audit).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("Audit this page");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Audit this page");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(audit).toBeVisible();
    await expect(row).toHaveCount(1, { timeout: 20_000 });
  });

  await test.step("hot reload of an inline-style-only change re-runs the open audit", async () => {
    // Fast Refresh patches the <h1>'s style attribute in place (same source location, no new nodes).
    const spacing = audit.getByRole("region", { name: "Off-token spacing" });
    const padded = spacing.getByTestId("audit-finding").filter({ hasText: "src/layout/PageHeader.tsx:14" });
    await expect(padded).toHaveCount(0);
    const file = join(tmp, HEADER);
    const src = readFileSync(file, "utf8");
    const next = src.replace('style={{ color: "#c0392b" }}', 'style={{ color: "#c0392b", padding: 13 }}');
    expect(next).not.toBe(src);
    writeFileSync(file, next);
    await expect(padded).toHaveCount(1, { timeout: 20_000 });
    await expect(padded).toContainText("13px");
  });
});

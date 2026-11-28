// Playwright project `token-usage` (derived from this file, see e2e/projects.mjs): Tokens "Where used" (#356): --color-accent outlines the New invoice button, lists Button.css, Select all; starts `inspa` itself
//
// E2E for the Tokens tab "Where used" (#356), with the fake agent: Where used on the primary
// colour token (--color-accent) outlines the New invoice button on the canvas with a count, lists
// the source lines that reference it (Button.css), and Select all turns the matches into one
// multi-selection (the same inspa:select path as the Library's Find instances).
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, openToken, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-usage-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString(); // the editor, not the canvas home (#327)
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Where used on --color-accent outlines the New invoice button; Select all selects every match", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const newInvoice = frame.getByRole("button", { name: "New invoice" }).first();
  const outlines = frame.locator('[data-inspa-overlay="token-usage"]:visible');
  const usage = page.getByRole("region", { name: "Where --color-accent is used" });
  let count = 0;

  await test.step("open the Tokens list", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(newInvoice).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "components");
    await expect(page.locator('[data-token="--color-accent"]')).toBeVisible({ timeout: 30_000 });
  });

  await test.step("every token name is readable at the default sidebar width (#879)", async () => {
    // A long name may lose a few pixels to its ellipsis next to the uses count; what #879 fixed was names squeezed to "-…".
    const names = page.locator(".ip-sys-row--token .ip-sys-name");
    const clipped = await names.evaluateAll((els) =>
      els.filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth < e.scrollWidth * 0.85).map((e) => `${e.textContent} (${e.clientWidth}/${e.scrollWidth}px)`),
    );
    expect(await names.count()).toBeGreaterThan(0); // only the first section is open
    expect(clipped, "token names clipped in the System list").toEqual([]);
  });

  await test.step("Where used: a count, and an outline on the New invoice button", async () => {
    await openToken(page, "--color-accent"); // selecting a token shows where it is used
    await expect(usage.getByTestId("token-usage-count")).toHaveText(/^\d+ on this page as .*background-color/, { timeout: 30_000 });
    count = Number(/^(\d+)/.exec((await usage.getByTestId("token-usage-count").textContent()) ?? "")![1]);
    expect(count).toBeGreaterThan(0);
    await expect(outlines).toHaveCount(Math.min(count, 200));
    const btn = (await newInvoice.boundingBox())!;
    const boxes = await outlines.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    const frameBox = (await page.locator('iframe[title="Your app"]').boundingBox())!;
    const hit = boxes.some(
      (b) => Math.abs(b.x + frameBox.x - btn.x) < 2 && Math.abs(b.y + frameBox.y - btn.y) < 2 && Math.abs(b.width - btn.width) < 2,
    );
    expect(hit, "an outline sits on the New invoice button").toBe(true);
  });

  await test.step("the panel fits the left sidebar: count, Select all and close are on screen (QA on #358)", async () => {
    // Wait for the file refs too: their nowrap lines used to widen the panel past the sidebar.
    await expect(usage.getByTestId("token-ref").first()).toBeVisible({ timeout: 30_000 });
    const sidebar = (await page.getByTestId("left-panel").boundingBox())!;
    const right = sidebar.x + sidebar.width + 1;
    const panel = (await usage.boundingBox())!;
    expect(panel.x + panel.width, "Where used panel's right edge").toBeLessThanOrEqual(right);
    for (const name of ["Select all", "Close Where used"]) {
      const b = (await usage.getByRole("button", { name }).boundingBox())!;
      expect(b.x + b.width, `${name} inside the sidebar`).toBeLessThanOrEqual(right);
    }
    const ref = (await usage.getByTestId("token-ref").first().boundingBox())!;
    expect(ref.x + ref.width, "file ref inside the sidebar").toBeLessThanOrEqual(right);
    // Nothing to scroll sideways to.
    const scrolls = await page.getByTestId("left-panel").evaluate((el) =>
      [el, ...Array.from(el.querySelectorAll("*"))].some((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "hidden" && getComputedStyle(n).overflowX !== "visible"),
    );
    expect(scrolls, "no horizontal scroll in the sidebar").toBe(false);
  });

  await test.step("the files that reference it, with line numbers", async () => {
    const refs = usage.getByTestId("token-ref");
    await expect(refs.filter({ hasText: /^src\/components\/Button\.css:\d+/ }).first()).toBeVisible({ timeout: 30_000 });
    // Declared in tokens.css (light and dark), listed after the uses.
    await expect(refs.filter({ hasText: /^src\/tokens\.css:\d+defined/ }).first()).toBeVisible();
    await refs.first().click();
    await expect(usage.getByRole("status")).toContainText("Copied src/");
  });

  await test.step("Select all: every match becomes one multi-selection", async () => {
    await usage.getByRole("button", { name: "Select all" }).click();
    const chip = page.getByTestId("selection-chip");
    if (count > 1) await expect(chip).toContainText(`${Math.min(count, 20)} elements`, { timeout: 30_000 });
    else await expect(chip).toContainText("<Button>", { timeout: 30_000 });
  });

  await test.step("closing removes the outlines", async () => {
    await usage.getByRole("button", { name: "Close Where used" }).click();
    await expect(outlines).toHaveCount(0);
  });
});

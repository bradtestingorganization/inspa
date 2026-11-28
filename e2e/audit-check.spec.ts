// Playwright project `audit-check` (derived from this file, see e2e/projects.mjs): design check on the live screen (#1376): an off-token padding in a temp copy → the check chip counts it → opening the chip outlines it on the page with a tag → hovering the tag previews the token → clicking writes it → Undo → Mark as intentional writes an inline exception and the value is no longer counted
//
// E2E for the design check on the live screen (#1376), with the fake agent: a throwaway copy of the demo
// gets one off-token padding (13px on the page title). The frame header's check chip counts the screen's
// off-system values; opening it draws one tag per value in the app frame (as many tags as the chip says),
// outlined in the warn colour. Pointing at the title's tag previews `--space-3` live (12px) and moving away
// restores 13px; clicking it writes `var(--space-3)` as one edit. After Undo, Mark as intentional writes
// `inspa-ignore-next-line spacing` above the element: the value leaves the count and the page, and sits in
// a closed "Intentional" group. Closing the popover removes every outline.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");
const OPEN = '<h1 className="page-header__title">';
const TAGGED = '<h1 className="page-header__title" style={{ padding: 13 }}>';
/** The overlay's warn colour (`CHECK_WARN`, #B45309) as the browser reports it. */
const WARN = "rgb(180, 83, 9)";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-audit-check-");
  const file = join(app, HEADER);
  const src = readFileSync(file, "utf8");
  const tagged = src.replace(OPEN, TAGGED);
  expect(tagged).not.toBe(src);
  writeFileSync(file, tagged);
  git(app, "commit", "-q", "-am", "off-token padding", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the check chip counts the screen, the page shows each value with a tag, a tag previews and applies its token, and an exception can be marked", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(app, HEADER);
  const original = readFileSync(file, "utf8");
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const padding = () => title.evaluate((el) => getComputedStyle(el).paddingTop);
  const chip = page.getByTestId("check-chip");
  const menu = page.getByTestId("check-menu");
  const list = page.getByTestId("design-check");
  const rows = list.getByTestId("check-item");
  const tags = frame.locator('[data-inspa-overlay="check-tag"]');
  const boxes = frame.locator('[data-inspa-overlay="check"]');
  const titleTag = tags.filter({ hasText: "13px → space-3" });
  const titleRow = rows.filter({ hasText: "13px → space-3" });
  const count = async () => Number(/^(\d+) off-system$/.exec((await chip.textContent()) ?? "")?.[1] ?? NaN);
  const openCheck = async () => {
    if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
    await expect(list).toBeVisible();
  };
  let n = 0;

  await test.step("closed: the chip counts the screen's off-system values and nothing is drawn on the page", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await expect(chip).toHaveText(/^\d+ off-system$/, { timeout: 30_000 });
    await expect(chip).toHaveAttribute("data-state", "warn");
    n = await count();
    expect(n).toBeGreaterThanOrEqual(1);
    await expect(tags).toHaveCount(0);
    await expect(boxes).toHaveCount(0);
  });

  await test.step("open: one tag per value on the page (the chip's count), outlined in the warn colour", async () => {
    await openCheck();
    await expect(rows).toHaveCount(n, { timeout: 20_000 });
    await expect(tags).toHaveCount(n, { timeout: 20_000 });
    await expect(titleTag).toHaveCount(1);
    await expect(titleRow).toHaveCount(1);
    await expect(titleRow).toContainText("src/layout/PageHeader.tsx");
    const look = await boxes.first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { border: cs.borderTopColor, style: cs.borderTopStyle, image: cs.backgroundImage };
    });
    expect(look).toEqual({ border: WARN, style: "solid", image: "none" });
    expect(await titleTag.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(WARN);
    // Nothing got selected by drawing.
    await expect(frame.locator('[data-inspa-overlay="select"]')).toBeHidden();
  });

  await test.step("pointing at a tag previews the token live; moving away restores the value", async () => {
    expect(await padding()).toBe("13px");
    await titleTag.hover();
    await expect.poll(padding).toBe("12px");
    await expect(titleRow).toHaveAttribute("data-hot", "true");
    expect(readText(file)).toBe(original); // a preview: nothing is written
    await frame.locator("body").hover({ position: { x: 5, y: 300 } });
    await expect.poll(padding).toBe("13px");
    // The same from the list.
    await titleRow.hover();
    await expect.poll(padding).toBe("12px");
    await page.getByTestId("check-summary").hover();
    await expect.poll(padding).toBe("13px");
  });

  await test.step("clicking the tag writes the token as one edit; the value leaves the chip, the list and the page", async () => {
    await titleTag.click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => readText(file), { timeout: 20_000 }).toContain('padding: "var(--space-3)"');
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("12px"), 75_000);
    await expect(chip).toHaveText(n > 1 ? `${n - 1} off-system` : "On system", { timeout: 20_000 });
    // The popover stayed open through the click in the frame, so the page still shows what is left.
    await expect(list).toBeVisible();
    await expect(titleTag).toHaveCount(0);
    await expect(tags).toHaveCount(n - 1);
    await expect(rows).toHaveCount(n - 1);
  });

  await test.step("one Undo → the value is back, on the chip and on the page", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("13px"), 75_000);
    await openCheck();
    await expect(chip).toHaveText(`${n} off-system`, { timeout: 20_000 });
    await expect(titleTag).toHaveCount(1, { timeout: 20_000 });
  });

  await test.step("Mark as intentional writes the inline exception; the value is not counted and sits in a closed group", async () => {
    await expect(list.getByTestId("check-intentional")).toHaveCount(0);
    await titleRow.getByTestId("check-mark").click();
    await expect.poll(() => readText(file), { timeout: 20_000 }).toBe(original.replace(`        ${TAGGED}`, `        {/* inspa-ignore-next-line spacing */}\n        ${TAGGED}`));
    await expect(chip).toHaveText(n > 1 ? `${n - 1} off-system` : "On system", { timeout: 20_000 });
    await expect(titleRow).toHaveCount(0);
    await expect(titleTag).toHaveCount(0, { timeout: 20_000 });
    await expect(tags).toHaveCount(n - 1);
    const group = list.getByTestId("check-intentional");
    await expect(group.locator("summary")).toHaveText("Intentional 1");
    expect(await group.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await group.locator("summary").click();
    await expect(group.getByTestId("check-intentional-item")).toContainText("padding: 13px");
    // The page still renders the value: it was kept on purpose.
    expect(await padding()).toBe("13px");
    // It stays that way after the hot reload moved the element down a line.
    await page.waitForTimeout(1500);
    await expect(chip).toHaveText(n > 1 ? `${n - 1} off-system` : "On system");
    await expect(group.locator("summary")).toHaveText("Intentional 1");
  });

  await test.step("closing the popover removes every outline and tag", async () => {
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(tags).toHaveCount(0);
    await expect(boxes).toHaveCount(0);
    await expect(chip).toHaveText(n > 1 ? `${n - 1} off-system` : "On system");
  });
});

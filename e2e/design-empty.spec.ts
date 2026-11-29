// Playwright project `design-empty` (derived from this file, see e2e/projects.mjs): the Design tab with nothing selected (#146): Nothing selected and its hint, the Project rows read from the editor's API, and the Design check card with the same count as the frame header's check chip; Review opens the check
//
// E2E for the empty Design tab (#146; master doc › Canvas screens › C03, right pane "Design"), with the fake agent:
// a throwaway copy of the demo gets one off-token padding (13px on the page title, as in audit-check.spec.ts), so
// the screen's design check has something to count. With nothing selected the Design tab says so, lists the
// project's Framework, Styling, Tokens, Components and Agent (a row the server can't tell is left out), and
// its Design check card shows the chip's number; Review opens the chip's popover. Selecting an element replaces
// the empty state with the Inspector, and clearing the selection brings it back.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");
const OPEN = '<h1 className="page-header__title">';
const TAGGED = '<h1 className="page-header__title" style={{ padding: 13 }}>';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-design-empty-");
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

test("nothing selected: the Design tab shows the project and the design check, and Review opens the check", async ({ page }) => {
  test.setTimeout(180_000);
  const frame = page.frameLocator(APP_FRAME);
  const title = frame.getByRole("heading", { name: "Invoices", level: 1 });
  const chip = page.getByTestId("check-chip");
  const empty = page.getByTestId("design-empty");
  const row = (label: string) => empty.locator(`[data-row-value="${label}"]`);

  await test.step("the editor opens with nothing selected: Nothing selected and its hint", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(empty).toBeVisible({ timeout: 20_000 });
    await expect(empty).toContainText("Nothing selected");
    await expect(empty).toContainText("Click anything in your app to see its styles and the tokens behind them. Press F to focus a screen.");
  });

  await test.step("the Project rows have the project's real values; what the server can't tell is left out", async () => {
    await expect(row("Tokens")).toHaveText(/^\d+( · light and dark)?$/, { timeout: 20_000 });
    // examples/ledgerly has a dark theme (tokens.css's [data-theme="dark"]).
    await expect(row("Tokens")).toContainText("light and dark");
    const n = Number(/^\d+/.exec((await row("Tokens").textContent()) ?? "")?.[0]);
    expect(n).toBeGreaterThan(0);
    await expect(row("Components")).toHaveText(/^\d+$/, { timeout: 20_000 });
    expect(Number(await row("Components").textContent())).toBeGreaterThan(0);
    // INSPA_AGENT=fake: the provider each run uses.
    await expect(row("Agent")).toHaveText("Fake agent", { timeout: 20_000 });
    // The server names the framework and the styling from the project's files (#165, GET /api/config).
    await expect(row("Framework")).toHaveText("Vite + React", { timeout: 20_000 });
    await expect(row("Styling")).toHaveText("Plain CSS", { timeout: 20_000 });
  });

  await test.step("the Design check card counts what the chip counts, by kind", async () => {
    await expect(chip).toHaveText(/^\d+ off-system$/, { timeout: 30_000 });
    const n = Number(/^(\d+)/.exec((await chip.textContent()) ?? "")?.[1]);
    expect(n).toBeGreaterThanOrEqual(1);
    const card = page.getByTestId("design-empty-check");
    await expect(card).toContainText("Design check");
    await expect(page.getByTestId("design-empty-check-count")).toHaveText(String(n));
    await expect(card).toContainText(/\d+ [a-z ]+ (and \d+ [a-z ]+ )?bypass(es)? your tokens\./);
    await expect(card).toContainText("spacing value");  });

  await test.step("Review opens the screen's design check", async () => {
    await expect(page.getByTestId("check-menu")).not.toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("design-check")).toBeHidden();
    await page.getByTestId("design-empty-review").click();
    await expect(page.getByTestId("design-check")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("check-menu")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
  });

  await test.step("a selection shows the Inspector; clearing it brings the empty state back", async () => {
    const button = frame.getByRole("button", { name: "New invoice" }).first();
    await expect(async () => {
      await button.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(empty).toHaveCount(0);
    await page.getByRole("button", { name: "Clear selection" }).first().click();
    await expect(empty).toBeVisible({ timeout: 10_000 });
    await expect(row("Agent")).toHaveText("Fake agent");
  });
});

// Playwright project `canvas-design-empty` (derived from this file, see e2e/projects.mjs): the canvas's Design tab with nothing selected (#146): Nothing selected and its hint, the Project rows, and the Design check card adding up every screen's header badge; Review opens the screen with the most and its design check; a selected screen shows its own Design
//
// E2E for the canvas overview's right pane (#146; master doc › Canvas screens › C03 Canvas, right pane "Design"),
// with the fake agent: a throwaway copy of the demo gets one off-token padding on the page title (13px, as in
// design-empty.spec.ts), which every page shows, and a seeded canvas of two screens. With nothing selected the
// Design tab shows Nothing selected, the project's rows (Tokens, Components, Agent; rows the server can't tell are
// left out) and a Design check card whose number is the sum of the screens' header badges. Selecting a screen shows
// its Design; clicking empty canvas brings the empty state back. Review focuses a screen and opens its design check.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const HEADER = join("src", "layout", "PageHeader.tsx");
const OPEN = '<h1 className="page-header__title">';
const TAGGED = '<h1 className="page-header__title" style={{ padding: 13 }}>';

const WORKSPACE = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-design-empty-");
  const file = join(app, HEADER);
  const src = readFileSync(file, "utf8");
  const tagged = src.replace(OPEN, TAGGED);
  expect(tagged).not.toBe(src);
  writeFileSync(file, tagged);
  git(app, "commit", "-q", "-am", "off-token padding", "--no-gpg-sign");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("canvas, nothing selected: the Design tab shows the project and the whole canvas's design check, and Review opens it", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = page.getByTestId("canvas-panel");
  const empty = panel.getByTestId("design-empty");
  const row = (label: string) => empty.locator(`[data-row-value="${label}"]`);
  const badges = page.getByTestId("canvas-check-badge");
  const screenEl = (route: string) => page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`);

  await test.step("the canvas opens with nothing selected: Nothing selected and its hint", async () => {
    await page.goto(inspaUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(empty).toBeVisible({ timeout: 20_000 });
    await expect(empty).toContainText("Nothing selected");
    await expect(empty).toContainText("Click anything in your app to see its styles and the tokens behind them. Press F to focus a screen.");
  });

  await test.step("the Project rows have the project's real values", async () => {
    await expect(row("Tokens")).toHaveText(/^\d+ · light and dark$/, { timeout: 20_000 });
    await expect(row("Components")).toHaveText(/^\d+$/, { timeout: 20_000 });
    expect(Number(await row("Components").textContent())).toBeGreaterThan(0);
    await expect(row("Agent")).toHaveText("Fake agent", { timeout: 20_000 });
  });

  await test.step("the Design check card adds up every screen's header badge, by kind", async () => {
    await expect(badges).toHaveCount(2, { timeout: 90_000 });
    const each = await badges.allTextContents();
    const total = each.reduce((n, t) => n + Number(/^(\d+) off-system$/.exec(t)?.[1] ?? 0), 0);
    // The tagged title is on both pages.
    expect(total).toBeGreaterThanOrEqual(2);
    const card = empty.getByTestId("design-empty-check");
    await expect(card).toContainText("Design check");
    await expect(empty.getByTestId("design-empty-check-count")).toHaveText(String(total), { timeout: 20_000 });
    await expect(card).toContainText(/bypass(es)? your tokens\./);
    await expect(card).toContainText("spacing value");
  });

  await test.step("a selected screen shows its Design; clicking empty canvas brings the empty state back", async () => {
    await screenEl("/customers").getByTestId("canvas-screen-title").click({ position: { x: 8, y: 8 } });
    await expect(panel.getByTestId("panel-focus")).toBeVisible();
    await expect(empty).toHaveCount(0);
    // The gap between the two screens is empty canvas.
    const a = await screenEl("/invoices").boundingBox();
    const b = await screenEl("/customers").boundingBox();
    expect(a && b).toBeTruthy();
    await page.mouse.click((a!.x + a!.width + b!.x) / 2, a!.y + a!.height / 2);
    await expect(empty).toBeVisible({ timeout: 10_000 });
    await expect(row("Agent")).toHaveText("Fake agent");
  });

  await test.step("Review focuses the screen with the most and opens its design check", async () => {
    await expect(page.getByTestId("design-check")).toHaveCount(0);
    await empty.getByTestId("design-empty-review").click();
    await expect(page.getByTestId("design-check")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("check-menu")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
  });
});

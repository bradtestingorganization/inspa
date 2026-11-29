// E2E for the neutral canvas (#249; master doc > Designer panel actions > P1-7): Settings > Appearance > Canvas:
// Neutral -> reload the canvas home -> its ground is #e7e7e7 in light and #131313 in dark, and the very first time
// the canvas ground is in the DOM it is already grey (no warm first frame). Warm puts #e9e7e0 back.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let homeUrl = "";
let editorUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-tone-");
  const started = await startInspa(app);
  inspa = started.child;
  homeUrl = started.url;
  editorUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Records the computed ground of `.ip-canvas-space` the first moment it is attached, before any later restyle. */
async function recordFirstGround(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __firstGround?: string };
    const look = () => {
      const el = document.querySelector(".ip-canvas-space");
      if (el && w.__firstGround === undefined) w.__firstGround = getComputedStyle(el).backgroundColor;
      return !!el;
    };
    // Init scripts run before <html> is parsed, so watch the document node itself.
    const mo = new MutationObserver(() => look() && mo.disconnect());
    mo.observe(document, { childList: true, subtree: true });
  });
}

const ground = (page: Page) => page.locator(".ip-canvas-space").first().evaluate((el) => getComputedStyle(el).backgroundColor);
const firstGround = (page: Page) => page.evaluate(() => (window as unknown as { __firstGround?: string }).__firstGround);

test("Settings > Canvas: Neutral is grey behind the frames after a reload, light and dark, with no warm first frame", async ({ page }) => {
  test.setTimeout(180_000);
  await recordFirstGround(page);

  await test.step("pick Neutral in Settings > Appearance", async () => {
    await page.goto(editorUrl);
    await page.getByTestId("settings-open").click({ timeout: 30_000 });
    const appearance = page.getByTestId("settings-appearance");
    const canvas = appearance.getByRole("group", { name: "Canvas" });
    await expect(canvas.getByRole("button", { name: "Warm" })).toHaveAttribute("aria-pressed", "true");
    await canvas.getByRole("button", { name: "Neutral" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-canvas", "neutral");
  });

  await test.step("reload the canvas home in light: #e7e7e7 from the first frame", async () => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    expect(await firstGround(page)).toBe("rgb(231, 231, 231)");
    expect(await ground(page)).toBe("rgb(231, 231, 231)");
  });

  await test.step("and in dark: #131313 from the first frame", async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    expect(await firstGround(page)).toBe("rgb(19, 19, 19)");
    expect(await ground(page)).toBe("rgb(19, 19, 19)");
  });

  await test.step("Warm puts the warm ground back, and it stays after a reload", async () => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(editorUrl);
    await page.getByTestId("settings-open").click({ timeout: 30_000 });
    await page.getByTestId("settings-appearance").getByRole("button", { name: "Warm" }).click();
    await expect(page.locator("html")).not.toHaveAttribute("data-canvas", /.*/);
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    expect(await ground(page)).toBe("rgb(233, 231, 224)");
  });
});

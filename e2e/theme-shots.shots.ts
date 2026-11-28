// `npm run theme:shots` (#782): screenshots of Inspa's key screens in the light and dark theme
// (emulated prefers-color-scheme), for the before/after pictures every theme PR posts (#538).
// Not part of `npm test`: only e2e/theme-shots.config.ts runs it, from scripts/theme-shots.mjs,
// which passes the output directory in INSPA_THEME_SHOTS_DIR.
//
// Starts `inspa` with the fake agent on a temp copy of the demo (the e2e helpers), walks
// canvas home → editor → Inspector → Tokens → command palette → Hand off sheet → variant board,
// and at each stop saves <nn>-<screen>-light.png and <nn>-<screen>-dark.png.
import { type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";

const outDir = process.env.INSPA_THEME_SHOTS_DIR;
let app = "";
let inspa: ChildProcess | undefined;
let base = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (!outDir) throw new Error("INSPA_THEME_SHOTS_DIR is not set: run `npm run theme:shots`, not this file directly");
  mkdirSync(outDir, { recursive: true });
  app = makeDemoCopy(".e2e-theme-shots-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  base = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

/** Save the page as it is now in light, then in dark, then go back to light. */
async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Two frames: the theme's custom properties restyle the editor and the app iframe.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(outDir!, `${name}-${scheme}.png`), animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("theme shots: the key screens in light and dark", async ({ page }) => {
  test.setTimeout(600_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const header = frame.getByRole("columnheader", { name: "Customer" });
  const failed: string[] = [];
  // Each stop is shot even if an earlier one broke, so one change in the UI doesn't lose every picture.
  const stop = async (name: string, go: () => Promise<void>) => {
    await test.step(name, async () => {
      try {
        await go();
        await shoot(page, name);
      } catch (err) {
        failed.push(`${name}: ${(err as Error).message.split("\n")[0]}`);
        await page.keyboard.press("Escape").catch(() => {});
      }
    });
  };

  await stop("01-canvas-home", async () => {
    await page.goto(base);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("canvas-screen").first()).toBeVisible({ timeout: 30_000 });
    // Wait for the app inside the home screen's iframe too, not just its frame: otherwise the
    // light shot often caught a blank white screen while the app was still loading (#927 QA).
    const screenFrame = '[data-testid="canvas-screen"][data-route="/"] iframe.ip-screen-frame';
    await expectInApp(
      page,
      () => expect(page.frameLocator(screenFrame).getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 30_000 }),
      120_000,
      screenFrame,
    );
  });

  await stop("02-editor", async () => {
    await page.goto(new URL("/?view=editor", base).toString());
    await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));
  });

  await stop("03-inspector", async () => {
    await selectInApp(page, header, "<InvoiceTable>");
    await page.getByRole("tab", { name: "Inspector" }).click();
    await expect(page.getByRole("complementary", { name: "Inspector" }).getByTestId("inspector-target")).toBeVisible();
  });

  await stop("04-tokens", async () => {
    await page.getByRole("tab", { name: "Components" }).click();
    await expect(page.locator('.ip-tokens [data-token="--color-accent"]')).toBeVisible({ timeout: 30_000 });
  });

  // The prompt box lives on the right panel's Prompt tab.
  const promptBox = async () => {
    await page.getByRole("tab", { name: "Prompt" }).click();
    return page.getByLabel("Describe the change");
  };

  await stop("05-command-palette", async () => {
    await page.getByRole("tab", { name: "Layers" }).click();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
  });
  await page.keyboard.press("Escape");

  await stop("06-handoff-sheet", async () => {
    // One fake-agent edit so the session has a step to hand off.
    const box = await promptBox(); // the selection chip shows on the Prompt tab
    await selectInApp(page, header, "<InvoiceTable>");
    await box.fill("Make the Customer header stand out");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.locator('.ip-status[role="status"]')).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await page.getByTestId("topbar-handoff").click();
    await expect(page.getByTestId("session-handoff")).toBeVisible();
    await expect(page.getByTestId("handoff-step-1")).toBeVisible();
  });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("session-handoff")).toBeHidden().catch(() => {});

  await stop("07-variant-board", async () => {
    const box = await promptBox(); // the selection chip shows on the Prompt tab
    await selectInApp(page, header, "<InvoiceTable>");
    await box.fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    const board = page.getByTestId("board-view");
    for (const l of ["A", "B", "C"]) {
      const sel = `iframe[title="Variant ${l} preview"]`;
      await expect(page.locator(sel)).toBeVisible({ timeout: 150_000 });
      await expectInApp(page, () => expect(page.frameLocator(sel).getByRole("table")).toBeVisible({ timeout: 30_000 }), 90_000, sel);
    }
    await expect(board).toBeVisible();
    // Waiting on C scrolled the board down: shoot it from the top (Original, A, B in view).
    await board.evaluate((el) => {
      for (let n: Element | null = el; n; n = n.parentElement) n.scrollTop = 0;
    });
  });

  expect(failed, `screens that could not be shot (the others were saved in ${outDir})`).toEqual([]);
});

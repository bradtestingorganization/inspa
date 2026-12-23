// A change shows on the canvas while every page on it is a picture: no page is live then, so none can report the change.
import type { ChildProcess } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("with every page a picture, a landed change and its undo redraw them with no reload", async ({ page }) => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-pictures-");
  const started = await startInspa(app, {}, { screenshots: true });
  inspa = started.child;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(started.url);
  const picture = page.locator("[data-testid=editor-snapshot] img, img[data-testid=editor-snapshot]").first();
  await expect(picture).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("iframe.ed-app")).toHaveCount(0);
  const pixels = () =>
    picture.evaluate(async (el: HTMLImageElement) => {
      const bytes = await crypto.subtle.digest("SHA-256", await (await fetch(el.currentSrc)).arrayBuffer());
      return [...new Uint8Array(bytes)].join();
    });
  const before = await pixels();
  const say = async (text: string) => {
    await page.getByTestId("composer-input").fill(text);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("chat-entry").filter({ hasText: text })).toHaveAttribute("data-status", "landed", { timeout: 90_000 });
  };
  await say("add a footer to every screen");
  // The fake agent only writes a comment, so the part to see is written here. No live page: nothing reports this write.
  appendFileSync(join(designDir(app), "src/tokens.css"), "\nbody * { color: rgb(255, 0, 0) !important; }\n");
  await say("add a banner to every screen");
  await expect.poll(pixels, { timeout: 30_000 }).not.toBe(before);
  const src = await picture.getAttribute("src");
  await page.getByTestId("chat-changes").last().getByRole("button", { name: "Undo" }).click();
  await expect(picture).not.toHaveAttribute("src", src!, { timeout: 30_000 });
});

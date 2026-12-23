// The only page is taken off the canvas, then the agent changes the app: the page comes back, or its change can't be seen.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("a change made with no page on the canvas brings the page back, and the new chat after it is empty", async ({ page }) => {
  test.setTimeout(150_000);
  app = makeDemoCopy(".e2e-page-returns-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(started.url);
  const frames = page.getByTestId("editor-frame");
  await expect(frames).toHaveCount(1, { timeout: 60_000 });
  await frames.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Delete");
  await expect(frames).toHaveCount(0);
  await page.getByTestId("composer-input").fill("add a footer to every screen");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "landed", { timeout: 90_000 });
  await expect(frames).toHaveCount(1, { timeout: 15_000 });
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByTestId("chat-entry")).toHaveCount(0);
});

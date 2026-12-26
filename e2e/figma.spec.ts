// Playwright project `figma` (derived from this file, see e2e/projects.mjs): a Figma design comes into the app through the
// chat, read from the stand-in of fake-figma.ts.
//   - a pasted link asks to connect Figma, says why a wrong token is refused, then reads the frame into the message
//   - sent without a word it is built; the chat shows what was asked, not what the agent was told
//   - the token is in no reply; Agents says Figma is connected, and disconnects it
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { FIGMA_LINK, FIGMA_TOKEN, startFakeFigma, type FakeFigma } from "./fake-figma.ts";
import { killTree, makeDemoCopy, openDesign, removeDir, startInspa } from "./helpers.js";

let config = "";
let app = "";
let figma: FakeFigma | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  config = mkdtempSync(join(tmpdir(), "inspa-e2e-figma-"));
  figma = await startFakeFigma();
  app = makeDemoCopy(".e2e-figma-");
  const started = await startInspa(app, { INSPA_FIGMA_API: figma.url, INSPA_CONFIG_DIR: config });
  inspa = started.child;
  inspaUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  await figma?.close();
  if (app) await removeDir(app);
  if (config) await removeDir(config);
});

test("paste a Figma link in the chat, connect, and build the design", async ({ page }) => {
  test.setTimeout(90_000);
  const replies: Array<Promise<string>> = [];
  page.on("response", (res) => {
    if (res.url().includes("/figma")) replies.push(res.text().catch(() => ""));
  });
  await page.goto(inspaUrl);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, FIGMA_LINK);

  const card = page.getByTestId("bring-figma");
  await expect(card.getByRole("heading")).toHaveText("Connect Figma");
  const token = card.getByLabel("Figma token");
  await expect(token).toBeFocused();
  expect((await new AxeBuilder({ page }).include('[data-testid="bring-figma"]').analyze()).violations).toEqual([]);
  await token.fill("not-the-token");
  await token.press("Enter");
  await expect(card.getByRole("alert").last()).toContainText("doesn't accept that token");
  await token.fill(FIGMA_TOKEN);
  await token.press("Enter");

  const chip = page.getByTestId("composer-attachment");
  await expect(chip).toContainText("Plant plans");
  await expect(card).toHaveCount(0);
  await expect(input).toHaveValue("");
  await page.getByTestId("composer-send").click();
  const chat = page.getByTestId("chat-body");
  await expect(chat).toContainText("Build this design");
  await expect(chip).toHaveCount(0);
  await expect(page.getByTestId("composer-stop")).toHaveCount(0, { timeout: 45_000 });
  await expect(chat).not.toContainText("From Figma");
  // The fake agent used none of the pictures, so none is left in the app.
  expect(existsSync(join(app, "src/assets/figma"))).toBe(false);
  expect((await Promise.all(replies)).join("\n")).not.toContain(FIGMA_TOKEN);

  await page.keyboard.press("Escape");
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-agents").click();
  const row = page.getByTestId("figma");
  await expect(row).toHaveAttribute("data-state", "connected");
  await row.getByRole("button", { name: "Disconnect Figma" }).click();
  await expect(row).toHaveAttribute("data-state", "off");
});

// Playwright project `share` (derived from this file, see e2e/projects.mjs): the Share menu, against the stand-in Inspa
// Cloud of fake-cloud.ts. Sign in, make a link of the running app, answer a comment, hand it to the chat, turn it off.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { type FakeCloud, startFakeCloud } from "./fake-cloud.ts";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let config = "";
let cloud: FakeCloud | undefined;
let inspa: ChildProcess | undefined;
let url = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  cloud = await startFakeCloud();
  config = mkdtempSync(join(tmpdir(), "inspa-e2e-share-"));
  app = makeDemoCopy(".e2e-share-");
  const started = await startInspa(app, { INSPA_CLOUD_URL: cloud.url, INSPA_CONFIG_DIR: config });
  inspa = started.child;
  url = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  cloud?.close();
  if (app) await removeDir(app);
  if (config) await removeDir(config);
});

test("a link from sign-in to turned off", async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.goto(url);
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("editor-share").click();
  const allow = context.waitForEvent("page");
  await page.getByTestId("share-sign-in").click();
  await (await allow).close();
  cloud!.allowed = true;
  await expect(page.getByTestId("share-create")).toBeVisible({ timeout: 20_000 });
  const axe = await new AxeBuilder({ page }).include("[data-testid=editor-share-pop]").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);

  await page.getByTestId("share-create").click();
  await expect(page.getByTestId("share-url")).toHaveAttribute("href", /\/p\//, { timeout: 90_000 });
  const sent = cloud!.versions[0] as { kind: string; pages: unknown[]; files: Array<{ path: string }> };
  expect(sent.kind).toBe("spa");
  expect(sent.pages.length).toBeGreaterThan(1);
  expect(sent.files.map((f) => f.path)).toContain("app/index.html");

  await expect(page.getByTestId("share-comment")).toContainText("Bigger");
  await page.getByTestId("share-answer").click();
  await page.locator("[name=body]").fill("Doing it now");
  await page.keyboard.press("Enter");
  await expect.poll(() => cloud!.comments.length).toBe(1);

  await expect(page.getByTestId("share-verdicts")).toContainText("Theo");
  const camera = () => page.evaluate(() => document.querySelector(".ed-canvas [style*='transform']")?.getAttribute("style"));
  const before = await camera();
  await page.getByTestId("share-show").click();
  await expect.poll(camera).not.toBe(before);

  await page.locator("[name=note]").fill("Warmer");
  await page.getByTestId("share-update").click();
  await expect.poll(() => cloud!.published[1], { timeout: 90_000 }).toMatchObject({ note: "Warmer" });
  const tab = (name: string) => page.getByTestId("share-tabs").getByRole("radio", { name });
  await tab("Versions").click();
  await expect(page.getByTestId("share-versions")).toContainText("Warmer");
  await tab("Settings").click();
  expect((await new AxeBuilder({ page }).include("[data-testid=editor-share-pop]").analyze()).violations.map((v) => v.id)).toEqual([]);

  await page.getByTestId("share-off").click();
  await expect.poll(() => cloud!.off).toBe(true);
  await expect(page.locator(".sh-url[data-off]")).toBeVisible();
});

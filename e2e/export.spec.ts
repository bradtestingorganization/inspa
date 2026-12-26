// Playwright project `export` (derived from this file, see e2e/projects.mjs): taking work out from the Export menu, with
// no GitHub. The original app gives images and its code; a design gives its changes as a patch that applies, and the
// code with them, without the undone change or the secrets. On Ledgerly with the fake agent.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, openDesign, removeDir, seedWorkspace, startInspa } from "./helpers";

const TABLE = "src/billing/InvoiceTable.tsx";
let app = "";
let out = "";
let inspa: ChildProcess | undefined;
let url = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-export-");
  out = mkdtempSync(join(tmpdir(), "inspa-e2e-export-"));
  writeFileSync(join(app, ".env"), "NOT_A_REAL_VALUE=1\n");
  const screen = (id: string, route: string, x: number) => ({ id, route, viewport: "desktop", x, y: 0, w: 1280, h: 800 });
  seedWorkspace(app, { schemaVersion: 1, screens: [screen("s1", "/", 0), screen("s2", "/customers", 1440)] });
  const started = await startInspa(app);
  inspa = started.child;
  url = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (out) await removeDir(out);
});

async function post(request: APIRequestContext, path: string, data: object): Promise<Record<string, unknown>> {
  const r = await request.post(new URL(path, url).toString(), { headers: { origin: new URL(url).origin }, data, timeout: 120_000 });
  expect(r.ok(), `${path} ${await r.text()}`).toBe(true);
  return (await r.json()) as Record<string, unknown>;
}

/** One step: two options for the table, and `pick` is kept. */
async function step(request: APIRequestContext, prompt: string, pick: number): Promise<void> {
  const context = { target: { file: TABLE, line: 14, component: "InvoiceTable" } };
  const { variants } = (await post(request, "/api/variants", { prompt, context, n: 2 })) as { variants: Array<{ id: string }> };
  await post(request, "/api/variants/continue", { id: variants[pick]!.id });
}

/** Presses `row` in the menu, and reads the file the browser saves. */
async function save(page: Page, row: string): Promise<{ name: string; file: string }> {
  const saved = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByTestId(row).click();
  const download = await saved;
  await expect(page.getByTestId("export-done")).toContainText(`${download.suggestedFilename()} is saved`);
  await page.getByTestId("export-again").click();
  return { name: download.suggestedFilename(), file: await download.path() };
}

/** Exports what the open Image window has picked, and gives the files' names and first bytes. */
async function saveImages(page: Page): Promise<{ name: string; bytes: Buffer }> {
  const saved = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByTestId("image-save").click();
  const download = await saved;
  await expect(page.getByTestId("image-sheet")).toHaveCount(0);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

test("the original app: images and the code, and why there is no pull request or patch", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(url);
  await expect(page.locator('[data-frame="s1"]')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("editor-handoff").click();
  for (const row of ["export-pr", "export-patch"]) {
    await expect(page.getByTestId(row)).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId(row)).toContainText("There are no changes yet");
  }
  const axe = await new AxeBuilder({ page }).include('[data-testid="editor-export-pop"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  // The page in the middle of the window is picked to begin with, at twice its size.
  await page.getByTestId("export-image").click();
  const sheet = page.getByTestId("image-sheet");
  await expect(sheet.locator("input:checked")).toHaveCount(1);
  const sheetAxe = await new AxeBuilder({ page }).include('[data-testid="image-sheet"]').analyze();
  expect(sheetAxe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  const png = await saveImages(page);
  expect(png.name).toMatch(/@2x\.png$/);
  expect(png.bytes.readUInt32BE(16)).toBe(2560);
  await expect(page.getByTestId("editor-handoff")).toBeFocused();

  // Shown in dark, a page is exported in dark.
  const corner = (png: Buffer) =>
    page.evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = new OffscreenCanvas(1, 1).getContext("2d")!;
      c.drawImage(img, img.naturalWidth - 8, 8, 1, 1, 0, 0, 1, 1);
      return c.getImageData(0, 0, 1, 1).data[0]!;
    }, png.toString("base64"));
  expect(await corner(png.bytes)).toBeGreaterThan(200);
  await page.getByTestId("editor-app-theme").click();
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-image").click();
  expect(await corner((await saveImages(page)).bytes)).toBeLessThan(60);

  // Every page, as WebP: one zip with a file for each.
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-image").click();
  await sheet.getByTestId("image-all").click();
  await sheet.getByRole("radio", { name: "WebP" }).click();
  await sheet.getByRole("radio", { name: "1x" }).click();
  await expect(sheet.getByTestId("image-save")).toHaveText("Export 2 images");
  const all = await saveImages(page);
  expect(all.name).toMatch(/-images\.zip$/);
  // Each file is named twice in a zip: before its bytes, and in the list at the end.
  expect(all.bytes.toString("latin1").match(/-images\/[\w%-]+\.webp/g)).toHaveLength(4);

  await page.getByTestId("editor-handoff").click();
  const zip = await save(page, "export-zip");
  expect(zip.name).toMatch(/\.zip$/);
  expect(readFileSync(zip.file).toString("latin1")).not.toContain("/.env");

  // With something selected, the image is of that.
  await page.keyboard.press("Escape");
  // A page is live once it is picked.
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await expect(page.locator('[data-frame="s1"] iframe')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await page.keyboard.press("e");
  const frame = page.locator('[data-frame="s1"] iframe');
  const f = await frame.evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await frame
    .contentFrame()
    .locator(".pill")
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  const pill = { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
  await page.mouse.move(pill.x, pill.y);
  await page.mouse.click(pill.x, pill.y);
  await expect(page.getByTestId("editor-selbar")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-image").click();
  await expect(sheet.getByTestId("image-what").getByRole("radio", { checked: true })).toContainText("Selected");
  await sheet.getByRole("radio", { name: "PNG" }).click();
  expect((await saveImages(page)).bytes.readUInt32BE(16)).toBeLessThan(1280);

  // Taking a copy changes nothing, so it makes no design.
  expect(existsSync(join(app, ".inspa", "worktrees", "designs"))).toBe(false);
});

test("a design: the patch applies to the app, the folder has the change, and neither has the undone one", async ({ page, request }) => {
  test.setTimeout(240_000);
  await openDesign(url);
  await step(request, "Louder header", 0);
  await step(request, "Quieter header", 1);
  await post(request, "/api/session/undo", {});
  const kept = readFileSync(join(app, ".inspa", "worktrees", "designs", "e2e-design", TABLE), "utf8");
  await page.goto(url);
  await expect(page.getByTestId("editor-handoff-count")).toHaveText("1", { timeout: 60_000 });
  await page.getByTestId("editor-handoff").click();

  const { name, file } = await save(page, "export-patch");
  expect(name).toMatch(/-e2e-design\.patch$/);
  git(app, "apply", file);
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(kept);
  expect(git(app, "status", "--porcelain", "-uall", "--", "src", "inspa", "package.json")).toBe(`M ${TABLE}`);
  git(app, "checkout", "--", ".");

  await page.getByTestId("export-folder").click();
  await page.getByTestId("export-into").fill(out);
  await page.getByTestId("export-into-save").click();
  const done = page.getByTestId("export-done");
  await expect(done).toContainText(out, { timeout: 60_000 });
  await expect(done.getByTestId("export-show")).toBeVisible();
  const folder = (await done.locator("p").textContent())!;
  expect(readFileSync(join(folder, TABLE), "utf8")).toBe(kept);
  for (const left of [".env", ".inspa", "node_modules", "inspa"]) expect(existsSync(join(folder, left)), left).toBe(false);

  await done.getByTestId("export-again").click();
  await page.getByTestId("export-pr").click();
  await expect(page.getByTestId("handoff").getByRole("heading")).toHaveText("This project isn't on GitHub yet", { timeout: 30_000 });
  await page.screenshot({ path: test.info().outputPath("no-github.png") });
  await page.getByTestId("handoff-other-ways").click();
  await expect(page.getByTestId("export-patch")).toBeVisible();
  await page.getByTestId("export-pr").click();
  await expect(page.getByTestId("handoff-other-ways")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-handoff")).toBeFocused();
});

test("a design goes into the app's own files next to work that is there, and comes out again", async ({ page, request }) => {
  test.setTimeout(180_000);
  await openDesign(url);
  await step(request, "Louder header", 0);
  await page.goto(url);
  await expect(page.getByTestId("editor-handoff-count")).toHaveText("1", { timeout: 60_000 });
  const original = readFileSync(join(app, TABLE), "utf8");
  const mine = `${original}// mine, not committed\n`;
  writeFileSync(join(app, TABLE), mine);
  const design = readFileSync(join(app, ".inspa", "worktrees", "designs", "e2e-design", TABLE), "utf8");

  await page.getByTestId("editor-handoff").click();
  await page.getByTestId("export-put-in").click();
  const sheet = page.getByTestId("put-in");
  await expect(sheet.getByTestId("put-in-file")).toContainText("your own changes stay");
  const axe = await new AxeBuilder({ page }).include('[data-testid="put-in"]').analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  await sheet.getByTestId("put-in-go").click();
  await expect(sheet.getByTestId("put-in-done")).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(`${design}// mine, not committed\n`);
  await sheet.getByTestId("put-in-undo").click();
  await expect(sheet.getByTestId("put-in-file")).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(mine);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-handoff")).toBeFocused();

  // Everything in the file is the person's own now: nothing is written until they pick.
  const all = original.replace(/^/gm, "// ");
  writeFileSync(join(app, TABLE), all);
  await page.getByTestId("editor-session").click();
  await page.getByTestId("designs-put-in").getByRole("button").click();
  await expect(sheet.getByTestId("put-in-clash")).toBeVisible();
  await expect(sheet.getByTestId("put-in-go")).toBeDisabled();
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(all);
  await sheet.getByRole("radio", { name: "Use the design's" }).click();
  await sheet.getByTestId("put-in-go").click();
  await expect(sheet.getByTestId("put-in-done")).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(join(app, TABLE), "utf8")).not.toBe(all);
  await sheet.getByTestId("put-in-undo").click();
  await expect(sheet.getByTestId("put-in-clash")).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(join(app, TABLE), "utf8")).toBe(all);
});

// Playwright project `asset-drop` (derived from this file, see e2e/projects.mjs): asset drop (#296): drop an SVG on the canvas → Use here → file in src/assets/ + source edit → Undo; starts `inspa` itself
//
// E2E for asset drop (#296, v3 criterion 7), with the fake agent: select the demo's "New invoice"
// button → drop a small SVG on the canvas (a synthetic DataTransfer, as thread.spec.ts pastes an
// image) → the asset bar names the file and its folder → Use here → src/assets/<name>.svg lands in
// the repo and the agent's edit puts data-inspa-asset="src/assets/<name>.svg" on the element, one
// History step → Undo removes both.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 1l2 5h5l-4 3 2 6-5-4-5 4 2-6-4-3h5z"/></svg>';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-asset-drop-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("drop an SVG on the canvas → Use here → the file lands in src/assets/ and the source uses it → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const asset = join(app, "src", "assets", "star.svg");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  expect(existsSync(asset)).toBe(false);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();

  await test.step("select New invoice", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, button, `InvoicesPage.tsx:${line}`);
  });

  await test.step("drag a file over the page, drop it on the canvas drop zone → the asset bar shows it", async () => {
    // A real OS file drag can't be scripted, so build the DataTransfer in the page and dispatch the
    // same dragenter (window) → drop (drop zone) a browser sends.
    const dt = await page.evaluateHandle((svg) => {
      const d = new DataTransfer();
      d.items.add(new File([svg], "Star.svg", { type: "image/svg+xml" }));
      return d;
    }, SVG);
    await page.locator("body").dispatchEvent("dragenter", { dataTransfer: dt });
    const zone = page.getByTestId("asset-dropzone");
    await expect(zone).toBeVisible();
    await expect(zone).toContainText("or use it on the selection");
    await zone.dispatchEvent("dragover", { dataTransfer: dt });
    await zone.dispatchEvent("drop", { dataTransfer: dt });
    await expect(zone).toBeHidden();
    await expect(page.getByTestId("asset-name")).toHaveText("Star.svg");
    await expect(page.getByTestId("asset-folder")).toContainText("src/assets/");
    await expect(page.getByTestId("asset-use")).toBeEnabled();
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Use here → the SVG is written to src/assets/ and the selection's source uses it", async () => {
    await page.getByTestId("asset-use").click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByTestId("asset-name")).toHaveCount(0);
    await expect.poll(() => readText(asset)).toBe(SVG);
    expect(readText(file).split("\n")[line - 1]).toContain('data-inspa-asset="src/assets/star.svg"');
    const status = git(app, "status", "--porcelain", "--untracked-files=all").split("\n").map((l) => l.trim()).sort();
    expect(status).toEqual(["?? src/assets/star.svg", "M src/billing/InvoicesPage.tsx"]);
    await expectInApp(page, () =>
      expect(button).toHaveAttribute("data-inspa-asset", "src/assets/star.svg", { timeout: 20_000 }),
    );
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toBeVisible();
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  await test.step("Undo → the file is gone and the source is back (one step)", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expect.poll(() => existsSync(asset), { timeout: 30_000 }).toBe(false);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});

test("a file drag that enters straight over the canvas (only the app frame sees it) still gets the drop zone and the sheet (#314)", async ({ page }) => {
  test.setTimeout(120_000);
  const button = page.frameLocator(APP_FRAME).getByRole("button", { name: "New invoice" }).first();
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  const frame = await (await page.locator(APP_FRAME).elementHandle())!.contentFrame();
  expect(frame).toBeTruthy();
  // The DataTransfer lives in the app's frame: the parent window never sees these events.
  const dt = await frame!.evaluateHandle((svg) => {
    const d = new DataTransfer();
    d.items.add(new File([svg], "Logo.svg", { type: "image/svg+xml" }));
    return d;
  }, SVG);
  const zone = page.getByTestId("asset-dropzone");
  await expect(zone).toBeHidden();
  // The overlay only speaks after the UI's hello, which may still be in flight: retry the enter.
  await expect(async () => {
    await frame!.locator("body").dispatchEvent("dragenter", { dataTransfer: dt });
    await expect(zone).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  // A drop that still lands in the app (before the zone took over) is forwarded, not lost.
  await frame!.locator("body").dispatchEvent("dragover", { dataTransfer: dt });
  await frame!.locator("body").dispatchEvent("drop", { dataTransfer: dt });
  await expect(zone).toBeHidden();
  await expect(page.getByTestId("asset-name")).toHaveText("Logo.svg");
  await expect(page.getByTestId("asset-folder")).toContainText("src/assets/");
  await page.getByTestId("asset-drop").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("asset-name")).toHaveCount(0);
  expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
});

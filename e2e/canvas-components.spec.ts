// Playwright project `canvas-components` (derived from this file, see e2e/projects.mjs): components on the canvas home (#1377): + Component adds Button as a node with a live grid of its variants (rows detected, then confirmed or edited), usage and design check in its title, its instances outlined on the live screens, hot reload, the editor's component view on double-click, a second one dragged in; starts `inspa` itself
//
// E2E for components on the canvas (#1377), on the invoices example:
//   - + Component lists the library; Add to canvas on Button places a node that renders the real
//     Button through the harness: rows `variant: primary / secondary`, columns Default / Hover / Disabled;
//   - the rows are shown as detected until Confirm; Edit rows changes them; both are saved in
//     `.inspa/workspace.json` (schema version 2);
//   - the title shows the file, the usage count, the live screens that show it and the design check;
//   - selecting the node outlines Button's instances on the live screen;
//   - editing Button.tsx on disk updates the node's cells through hot reload;
//   - dragging Card from the list onto the canvas adds a second node where it is dropped;
//   - double-click opens the component view in the editor; the nodes survive a reload.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 1,
  screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-components-");
  seedWorkspace(tmp, WORKSPACE);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Saved {
  schemaVersion: number;
  components?: Array<{ id: string; name: string; file: string; x: number; y: number; w: number; h: number; rows?: Array<{ prop: string; values: string[] }> }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { schemaVersion: 0 };
  }
};

const node = (page: Page, name: string) => page.locator(`[data-testid="canvas-component"][data-name="${name}"]`);
/** The live render of one cell: row `n` (0-based), the column of `state`. */
const cell = (page: Page, name: string, row: number, state: string) => node(page, name).locator(`[data-testid="component-cell"][data-state="${state}"]`).nth(row).frameLocator("iframe");

test("components on the canvas: a live grid of variants, usage, instances, hot reload and the component view", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="canvas-screen"] iframe')).toBeVisible({ timeout: 30_000 });

  await test.step("+ Component: Add to canvas on Button places a node with the real component in a grid", async () => {
    await page.getByTestId("canvas-add-component").click();
    const item = page.locator('[data-testid="component-item"][data-name="Button"]');
    await expect(item).toBeVisible({ timeout: 15_000 });
    await expect(item).toContainText(/\d+ uses?/);
    await item.getByTestId("component-add").click();
    await expect(node(page, "Button")).toBeVisible();
    await expect(node(page, "Button")).toHaveAttribute("data-selected", "true");
    // Rows from the prop type, columns for the states that apply (Button passes a <button>'s attributes through).
    await expect(node(page, "Button").getByTestId("component-row")).toHaveText(["variant: primary", "variant: secondary"], { timeout: 15_000 });
    await expect(node(page, "Button").getByTestId("component-col")).toHaveText(["Default", "Hover", "Disabled"]);
    await expect(node(page, "Button").getByTestId("component-cell")).toHaveCount(6);
    // Each cell is the real component in the app's own styles.
    await expect(cell(page, "Button", 0, "default").locator("button.btn--primary")).toBeVisible({ timeout: 30_000 });
    await expect(cell(page, "Button", 1, "default").locator("button.btn--secondary")).toBeVisible({ timeout: 30_000 });
    await expect(cell(page, "Button", 1, "disabled").locator("button.btn--secondary")).toBeDisabled({ timeout: 30_000 });
    await expect(cell(page, "Button", 0, "hover").locator("button.btn--primary")).toBeVisible({ timeout: 30_000 });
  });

  await test.step("nothing is inferred silently: the rows are detected until confirmed, then saved (version 2)", async () => {
    const rows = node(page, "Button").getByTestId("component-rows");
    await expect(rows).toContainText("Detected rows: variant (primary, secondary)");
    await expect(rows).not.toHaveAttribute("data-confirmed", "true");
    expect(saved().components?.[0]?.rows).toBeUndefined();
    await rows.getByTestId("component-rows-confirm").click();
    await expect(rows).toHaveAttribute("data-confirmed", "true");
    await expect(rows.getByTestId("component-rows-confirm")).toHaveCount(0);
    await expect.poll(() => saved().components?.[0]?.rows).toEqual([{ prop: "variant", values: ["primary", "secondary"] }]);
    expect(saved().schemaVersion).toBe(2);
    expect(saved().components?.[0]).toMatchObject({ id: "c1", name: "Button", file: "src/components/Button.tsx" });
  });

  await test.step("the title: file, usage count, the live screens that show it, and the design check", async () => {
    const meta = node(page, "Button").getByTestId("component-meta");
    await expect(meta).toContainText("src/components/Button.tsx");
    await expect(meta).toContainText(/\d+ uses/);
    await expect(meta).toContainText("on 1 of 1 live screen", { timeout: 15_000 });
    await expect(node(page, "Button").getByTestId("component-check")).toHaveText(/On system|\d+ off-system/, { timeout: 30_000 });
  });

  await test.step("selecting the node outlines every Button on the live screen", async () => {
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    await node(page, "Button").getByTestId("canvas-component-title").click({ position: { x: 8, y: 8 } });
    const outlines = page.locator('[data-testid="component-instances"][data-screen-id="s1"] [data-testid="component-instance"]');
    await expect(outlines).toHaveCount(2, { timeout: 15_000 });
    // An outline sits on the button it marks.
    const frame = page.locator('[data-testid="canvas-screen"][data-screen="s1"]').frameLocator("iframe");
    const button = (await frame.getByRole("button", { name: "Export" }).boundingBox())!;
    const first = (await outlines.first().boundingBox())!;
    expect(Math.abs(first.x - button.x)).toBeLessThan(3);
    expect(Math.abs(first.y - button.y)).toBeLessThan(3);
    expect(Math.abs(first.width - button.width)).toBeLessThan(3);
    await test.info().attach("canvas-component-button.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "canvas-component-button.png") });
    // Deselecting removes them.
    await page.getByTestId("canvas-space").click({ position: { x: 20, y: 20 } });
    await expect(outlines).toHaveCount(0);
  });

  await test.step("Edit rows: the designer chooses the rows", async () => {
    await node(page, "Button").getByTestId("component-rows-edit").click();
    const form = node(page, "Button").getByTestId("component-rows-form");
    await form.getByLabel("primary").uncheck();
    await form.getByTestId("component-rows-save").click();
    await expect(node(page, "Button").getByTestId("component-row")).toHaveText(["variant: secondary"]);
    await expect(node(page, "Button").getByTestId("component-cell")).toHaveCount(3);
    await expect.poll(() => saved().components?.[0]?.rows).toEqual([{ prop: "variant", values: ["secondary"] }]);
  });

  await test.step("editing the component updates the node through hot reload", async () => {
    const file = join(tmp, "src/components/Button.tsx");
    const src = readFileSync(file, "utf8");
    expect(src).toContain("<button type={type}");
    writeFileSync(file, src.replace("<button type={type}", '<button data-edited="yes" type={type}'));
    await expect(cell(page, "Button", 0, "default").locator('button[data-edited="yes"]')).toBeVisible({ timeout: 30_000 });
    // The live screen got it too.
    await expect(page.locator('[data-testid="canvas-screen"][data-screen="s1"]').frameLocator("iframe").locator('button[data-edited="yes"]').first()).toBeVisible({ timeout: 30_000 });
  });

  await test.step("dragging a component from the list onto the canvas adds a node where it is dropped", async () => {
    await page.getByTestId("canvas-add-component").click();
    const item = page.locator('[data-testid="component-item"][data-name="Card"]');
    await expect(item).toBeVisible();
    // Button is on the canvas already: its entry shows it instead of adding it twice.
    await expect(page.locator('[data-testid="component-item"][data-name="Button"]').getByTestId("component-add")).toHaveText("Show");
    const space = (await page.getByTestId("canvas-space").boundingBox())!;
    await item.dragTo(page.getByTestId("canvas-space"), { targetPosition: { x: space.width - 200, y: space.height - 160 } });
    await expect(node(page, "Card")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => saved().components?.map((c) => c.name)).toEqual(["Button", "Card"]);
    await page.keyboard.press("Escape");
  });

  await test.step("double-click opens the component view in the editor; the nodes survive a reload", async () => {
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    await node(page, "Button").locator(".ip-cnode-facts").dblclick();
    await expect(page.getByTestId("component-view-bar")).toContainText("<Button>", { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId("canvas-component")).toHaveCount(2, { timeout: 30_000 });
    await expect(node(page, "Button").getByTestId("component-row")).toHaveText(["variant: secondary"], { timeout: 15_000 });
    await expect(node(page, "Button").getByTestId("component-rows")).toHaveAttribute("data-confirmed", "true");
  });

  await test.step("Remove takes the node off the canvas (Undo brings it back)", async () => {
    await node(page, "Card").getByRole("button", { name: "Remove Card from the canvas" }).click();
    await expect(page.getByTestId("canvas-component")).toHaveCount(1);
    await expect.poll(() => saved().components?.map((c) => c.name)).toEqual(["Button"]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("canvas-component")).toHaveCount(2);
  });
});

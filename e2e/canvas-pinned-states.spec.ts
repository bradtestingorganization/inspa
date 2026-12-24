// Playwright project `canvas-pinned-states` (derived from this file, see e2e/projects.mjs): pinned states, saved
// (#234; master doc › E04 Frames › FR-10) on examples/ledgerly, INSPA_AGENT=fake, with the real overlay answering
// `inspa:capture-state` / `inspa:restore-state` (@inspa/protocol, #440):
//   1. "Pin the app's current state" on Invoices asks for a name, then a frame so named sits beside Invoices;
//   2. the daemon keeps it: `.inspa/workspace.json` holds it as a `pin-…` pin with a protocol recipe, and it is still
//      there after a reload (an editor-1 `p1` id was dropped by the daemon's parsePins on save, so pins vanished);
//   3. the pinned frame asks its app to restore the recipe once it is ready.
//   4. it can be deleted: from the state menu, from its own menu and with the Delete key, each with an undo.
// The state chip's own pinned rows and "Couldn't reach this state" are #560's (e2e/editor-frame-states.spec.ts).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

// The second test deletes what the first one pinned.
test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-pinned-states-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type SavedPin = { id: string; name: string; kind: string; route: string; recipe: { route: string; state: string | null; steps: unknown[] } };
const savedPins = (id: string): SavedPin[] => {
  const doc = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as { screens: Array<{ id: string; pinned?: SavedPin[] }> };
  return doc.screens.find((s) => s.id === id)?.pinned ?? [];
};

const pinnedFrame = (page: Page) => page.locator('[data-frame^="s2~pin-pin-"]');

async function open(page: Page, reload = false) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await (reload ? page.reload() : page.goto(baseUrl));
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Shift+!");
}

test("pin Invoices' current state: a named frame beside it, kept by the daemon across a reload", async ({ page }) => {
  test.setTimeout(120_000);
  // Every restore answer a frame's app sends the editor, from before the editor's own scripts run.
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const w = window as unknown as { __restores: unknown[] };
    w.__restores = [];
    window.addEventListener("message", (e) => {
      const m = e.data as { type?: string } | null;
      if (m?.type === "inspa:state-restored") w.__restores.push(m);
    });
  });
  const restores = () => page.evaluate(() => (window as unknown as { __restores: Array<{ ok: boolean }> }).__restores);
  await open(page);

  // V3-02 T-CV-07: a frame's chips show on hover (hidden at rest).
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 4, y: 12 } }); // a picked page is live, so it can say what is open
  await expect(page.locator('[data-frame="s2"] iframe.ed-app')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  // The app has said it is ready (it declared its fixture states), so its overlay answers.
  await expect(page.locator('[data-frame="s2"]').getByTestId("editor-frame-state").locator(".c")).toHaveText(/of [1-9]/, { timeout: 30_000 });
  await page.locator('[data-frame="s2"]').getByTestId("editor-frame-state").click();
  await page.getByTestId("editor-frame-state-menu").getByText("Pin the app's current state").click();
  const dialog = page.getByTestId("editor-pin-dialog");
  const name = dialog.getByRole("textbox", { name: "Name" });
  await expect(name).toBeVisible({ timeout: 10_000 });
  await expect(name).toHaveValue(/^Invoices · /);
  await name.fill("Invoices · All invoices");
  await name.press("Enter");
  await expect(dialog).toBeHidden();

  // A frame so named sits beside Invoices.
  await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 10_000 });
  await expect(pinnedFrame(page)).toContainText("Invoices · All invoices");
  const [s2, pin] = await Promise.all([page.locator('[data-frame="s2"]').boundingBox(), pinnedFrame(page).boundingBox()]);
  expect(pin!.x).toBeGreaterThan(s2!.x + s2!.width);

  // The daemon kept it, in its own shape.
  await expect.poll(() => savedPins("s2").length).toBe(1);
  const [saved] = savedPins("s2");
  expect(saved).toMatchObject({ name: "Invoices · All invoices", kind: "modal", recipe: { route: "/invoices", state: null } });
  expect(saved!.id).toMatch(/^pin-invoices-all-invoices-[0-9a-f]{6}$/);
  expect(Array.isArray(saved!.recipe.steps)).toBe(true);

  // Reload: still there, and the pinned frame's app is asked to restore it.
  await open(page, true);
  await expect(pinnedFrame(page)).toHaveCount(1);
  await expect(pinnedFrame(page)).toContainText("Invoices · All invoices");
  expect(savedPins("s2").map((p) => p.id)).toEqual([saved!.id]);
  // Zoom to the pinned frame (⇧2) so it runs live; once its app is ready, the editor sends it the recipe.
  await pinnedFrame(page).getByTestId("editor-frame-header").click();
  await page.keyboard.press("Shift+@");
  await expect(pinnedFrame(page).getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
  await expect.poll(restores, { timeout: 20_000 }).toContainEqual(expect.objectContaining({ ok: true }));
  await expect(pinnedFrame(page).getByTestId("editor-frame-unreachable")).toHaveCount(0);
});

test("a pinned state can be deleted from its page's state menu, its own menu and with the keyboard, and undone", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await expect(pinnedFrame(page)).toHaveCount(1);
  const undo = () => page.getByRole("button", { name: "Undo", exact: true }).click();
  const gone = async () => {
    await expect(page.getByText("Deleted Invoices · All invoices")).toBeVisible();
    await expect(pinnedFrame(page)).toHaveCount(0);
    await expect.poll(() => savedPins("s2").length).toBe(0);
  };
  const back = async () => {
    await expect(pinnedFrame(page)).toHaveCount(1);
    await expect.poll(() => savedPins("s2").length).toBe(1);
  };

  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 4, y: 12 } });
  await page.locator('[data-frame="s2"]').getByTestId("editor-frame-state").click();
  const row = page.getByTestId("editor-frame-state-menu").locator('[data-group="pinned"] [data-item^="pin-"]');
  await row.hover();
  await row.getByRole("button", { name: "Delete Invoices · All invoices" }).click();
  await gone();
  await undo();
  await back();

  await pinnedFrame(page)
    .getByTestId("editor-frame-header")
    .click({ button: "right", position: { x: 4, y: 12 } });
  await page.getByRole("menuitem", { name: "Delete pinned state" }).click();
  await gone();
  await undo();
  await back();

  await pinnedFrame(page)
    .getByTestId("editor-frame-header")
    .click({ position: { x: 4, y: 12 } });
  await page.keyboard.press("Delete");
  await gone();
});

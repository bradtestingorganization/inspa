// Playwright project `canvas-states` (derived from this file, see e2e/projects.mjs): states beside a screen on the canvas home (#1375): the States control adds a row of smaller frames (Empty, Error, Loading, Request error), a state that renders like Live is dithered and "missing", frames follow and go with their screen, double-click opens the editor with the state forced; starts `inspa` itself
//
// E2E for states beside a screen (#1375), on the invoices example, which declares the data states
// `empty` and `error` (its Invoices page has a design for both; its Dashboard page has none):
//   - States on /invoices adds four sibling frames in a row beside it, smaller, titled with the
//     state and route, each running the app live in its state; the screen it would cover moves out of the way;
//   - Empty and Error render differently from Live there, so they are not "missing";
//   - on /dashboard the same states render exactly like Live: dithered and labelled "missing";
//   - the frames stay live (never unmounted); × removes one; the frames follow the screen when it is dragged;
//   - double-click opens the editor on the screen with the state forced;
//   - turning the control off (or deleting the screen) removes the frames; the layout is saved
//     as schema version 2.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/dashboard", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-states-");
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
  screens: Array<{ id: string; x: number; y: number; states?: string[] }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { schemaVersion: 0, screens: [] };
  }
};

const screen = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);
const states = (page: Page, id: string) => page.locator(`[data-testid="canvas-state"][data-of="${id}"]`);
const state = (page: Page, id: string, name: string) => page.locator(`[data-testid="canvas-state"][data-of="${id}"][data-state="${name}"]`);
/** Select a screen, then use its States control. */
async function toggleStates(page: Page, id: string) {
  await screen(page, id).getByTestId("canvas-screen-title").click({ position: { x: 6, y: 6 } });
  await menuClick(screen(page, id).getByTestId("canvas-states-toggle"), `screen-more-${id}`); // Ink v8: in the screen header's ⋯ menu
}

test("states beside a screen: a row of frames, missing ones dithered, they follow the screen and open the editor", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  // The app's declared states are known once a frame has loaded.
  await expect(screen(page, "s1").locator("iframe")).toBeVisible({ timeout: 30_000 });
  await expect(screen(page, "s1").frameLocator("iframe").getByRole("table")).toBeVisible({ timeout: 30_000 });

  await test.step("States on /invoices: four smaller frames in a row beside it, titled with the state", async () => {
    await toggleStates(page, "s1");
    await expect(states(page, "s1")).toHaveCount(4);
    await expect(states(page, "s1").getByTestId("canvas-state-title")).toHaveText([/^Empty/, /^Error/, /^Loading/, /^Request error/]);
    await expect(screen(page, "s1").getByTestId("canvas-states-toggle")).toHaveAttribute("aria-pressed", "true");
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    const parent = (await screen(page, "s1").locator(".ip-screen-body").boundingBox())!;
    const boxes = await Promise.all(["empty", "error", "loading", "request-error"].map(async (n) => (await state(page, "s1", n).locator(".ip-screen-body").boundingBox())!));
    // Smaller (half), top-aligned, left to right, starting right of the screen.
    for (const b of boxes) {
      expect(b.width / parent.width).toBeCloseTo(0.5, 1);
      expect(Math.abs(b.y - parent.y)).toBeLessThan(2);
    }
    expect(boxes[0]!.x).toBeGreaterThan(parent.x + parent.width);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.x).toBeGreaterThan(boxes[i - 1]!.x + boxes[i - 1]!.width);
    // The screen the row would cover moved past it, and the layout is saved as version 2.
    const other = (await screen(page, "s2").locator(".ip-screen-body").boundingBox())!;
    expect(other.x).toBeGreaterThan(boxes[3]!.x + boxes[3]!.width);
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.states).toEqual(["empty", "error", "loading", "request-error"]);
    expect(saved().schemaVersion).toBe(2);
    expect(saved().screens.find((s) => s.id === "s2")!.x).toBeGreaterThan(1400);
  });

  await test.step("the frames run the app live in their state; Empty and Error have their own design on /invoices", async () => {
    await expect(states(page, "s1").locator("iframe")).toHaveCount(4, { timeout: 60_000 });
    await expect(state(page, "s1", "loading").getByTestId("canvas-state-title")).toContainText("Loading · /invoices");
    await expect(state(page, "s1", "loading").frameLocator("iframe").getByText("Loading invoices…").first()).toBeVisible({ timeout: 30_000 });
    await expect(state(page, "s1", "request-error").frameLocator("iframe").getByText("We couldn't load your invoices")).toBeVisible({ timeout: 30_000 });
    await expect(state(page, "s1", "empty")).toHaveAttribute("data-verdict", "shown", { timeout: 120_000 });
    await expect(state(page, "s1", "error")).toHaveAttribute("data-verdict", "shown", { timeout: 120_000 });
    await expect(state(page, "s1", "empty").getByTestId("canvas-state-missing")).toHaveCount(0);
    await test.info().attach("canvas-states-invoices.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "canvas-states-invoices.png") });
  });

  await test.step("on /dashboard the declared states render like Live: a warn edge and labelled missing", async () => {
    await toggleStates(page, "s2");
    await expect(states(page, "s2")).toHaveCount(4);
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    for (const name of ["empty", "error"]) {
      await expect(state(page, "s2", name)).toHaveAttribute("data-verdict", "missing", { timeout: 120_000 });
      await expect(state(page, "s2", name).getByTestId("canvas-state-missing")).toHaveText("missing");
      await expect(state(page, "s2", name).locator(".ip-sframe-missing-edge")).toHaveCount(1);
    }
    // The label is in the warn colour, and the frame has a warn inset edge (Ink v8, I6): no checker, never the spark.
    const look = await state(page, "s2", "empty").evaluate((el) => {
      const warn = getComputedStyle(document.documentElement).getPropertyValue("--ip-warn").trim();
      const probe = document.createElement("span");
      probe.style.color = warn;
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return {
        label: getComputedStyle(el.querySelector('[data-testid="canvas-state-missing"]')!).color,
        want,
        edge: getComputedStyle(el.querySelector(".ip-sframe-missing-edge")!).boxShadow,
        texture: getComputedStyle(el.querySelector(".ip-sframe-missing-edge")!).backgroundImage,
      };
    });
    expect(look.label).toBe(look.want);
    expect(look.edge).toContain(look.want);
    expect(look.edge).toContain("inset");
    expect(look.texture).toBe("none");
    await test.info().attach("canvas-states-missing.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "canvas-states-missing.png") });
  });

  await test.step("a clicked frame is selected; every frame stays live, in its state", async () => {
    await state(page, "s1", "empty").locator(".ip-screen-body").click();
    await expect(state(page, "s1", "empty")).toHaveAttribute("data-selected", "true");
    await expect(state(page, "s1", "empty").getByTestId("canvas-state-live")).toHaveAttribute("src", /\/invoices\?state=empty$/);
    await expect(state(page, "s1", "empty").frameLocator("iframe").getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await state(page, "s1", "error").locator(".ip-screen-body").click();
    await expect(states(page, "s1").locator("iframe")).toHaveCount(4);
    await expect(state(page, "s1", "error").getByTestId("canvas-state-live")).toHaveAttribute("src", /state=error/);
  });

  await test.step("× removes one state view (saved); undo brings it back", async () => {
    await state(page, "s2", "loading").hover();
    await state(page, "s2", "loading").getByTestId("canvas-state-remove").click();
    await expect(state(page, "s2", "loading")).toHaveCount(0);
    await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.states).toEqual(["empty", "error", "request-error"]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(states(page, "s2")).toHaveCount(4);
  });

  await test.step("the frames follow their screen when it is dragged", async () => {
    const before = (await state(page, "s1", "empty").boundingBox())!;
    const title = (await screen(page, "s1").getByTestId("canvas-screen-title").boundingBox())!;
    await page.mouse.move(title.x + 8, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(title.x + 8, title.y + title.height / 2 + 40, { steps: 4 });
    // While dragging, the frames are already drawn moved.
    expect(Math.abs((await state(page, "s1", "empty").boundingBox())!.y - before.y - 40)).toBeLessThan(2);
    await page.mouse.up();
    const after = (await state(page, "s1", "empty").boundingBox())!;
    expect(Math.abs(after.y - before.y - 40)).toBeLessThan(2);
    expect(Math.abs(after.x - before.x)).toBeLessThan(2);
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.y).toBeGreaterThan(0);
  });

  await test.step("double-click opens the editor on the screen with the state forced", async () => {
    await state(page, "s1", "empty").locator(".ip-screen-body").dblclick();
    const app = page.locator('iframe[title="Your app"]');
    await expect(app).toHaveAttribute("src", /\/invoices\?state=empty/, { timeout: 30_000 });
    await expect(page.frameLocator('iframe[title="Your app"]').getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("data-state-chip")).toContainText("Data: Empty", { timeout: 15_000 });
    // Back to the canvas.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 15_000 });
    await expect(states(page, "s1")).toHaveCount(4);
  });

  await test.step("Loading opens the editor with the page's requests held", async () => {
    await state(page, "s1", "loading").locator(".ip-screen-body").dblclick();
    await expect(page.locator('iframe[title="Your app"]')).toHaveAttribute("src", /__inspa_requests=loading/, { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 15_000 });
  });

  await test.step("turning the control off removes the frames; deleting a screen removes its frames with it", async () => {
    await toggleStates(page, "s2");
    await expect(states(page, "s2")).toHaveCount(0);
    await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.states).toBeUndefined();
    await screen(page, "s1").getByTestId("canvas-screen-title").click({ position: { x: 6, y: 6 } });
    await page.getByTestId("canvas-space").press("Delete");
    await expect(page.getByTestId("canvas-screen")).toHaveCount(1);
    await expect(page.getByTestId("canvas-state")).toHaveCount(0);
    // Undo brings the screen back with its states.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(states(page, "s1")).toHaveCount(4);
  });
});

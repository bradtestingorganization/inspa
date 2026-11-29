// Arrange by flow on the new editor's canvas (master doc › E05 Flow, FR-15; #742), on the Ledgerly demo with
// INSPA_EDITOR=2 and INSPA_AGENT=fake:
//   1. The canvas menu's Arrange by flow lays the frames left to right in navigation order, 80 px apart, from the
//      frames' top-left corner, gliding there on transform only (320 ms), and the layout is saved.
//   2. ⌘Z takes the whole arrange back in one step; so does the toast's Undo.
//   3. Reduced motion: no glide, the frames are just there.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Scattered, and out of flow order: Dashboard → Invoices → Customers.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 2900,
      y: 1400,
      w: 1280,
      h: 800,
    },
    {
      id: "s3",
      route: "/customers",
      label: "Customers",
      viewport: "desktop",
      x: 1500,
      y: 2400,
      w: 1280,
      h: 800,
    },
  ],
  sections: [],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
};
const START = { s1: [0, 0], s2: [2900, 1400], s3: [1500, 2400] };
const ARRANGED = { s1: [0, 0], s2: [1360, 0], s3: [2720, 0] };

// One server and one layout for both tests: each puts the layout back, and they run one after the other.
test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-arrange-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app, { INSPA_EDITOR: "2" });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const places = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) => [
        f.dataset.frame,
        [parseFloat(f.style.left), parseFloat(f.style.top)],
      ]),
    ),
  );

/** A point on the empty canvas: no frame, island or connector under it. */
const emptyPoint = (page: Page) =>
  page.evaluate(() => {
    for (let y = 120; y < innerHeight - 120; y += 40)
      for (let x = 120; x < innerWidth - 120; x += 40) {
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        if (el && (el.dataset.testid === "editor-canvas" || el.dataset.testid === "editor-world")) return { x, y };
      }
    throw new Error("no empty canvas point");
  });

async function arrangeFromMenu(page: Page) {
  const at = await emptyPoint(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  await page.getByRole("menuitem", { name: /Arrange by flow/ }).click();
}

async function savedPlaces(): Promise<Record<string, number[]>> {
  const r = await fetch(new URL("/api/workspace", baseUrl));
  const { workspace } = (await r.json()) as {
    workspace: { screens: { id: string; x: number; y: number }[] };
  };
  return Object.fromEntries(workspace.screens.map((s) => [s.id, [s.x, s.y]]));
}

test.describe("with motion", () => {
  // The suite runs with reduced motion on (playwright.config.ts); the glide needs it off.
  test.use({ contextOptions: { reducedMotion: "no-preference" } });
  test("Arrange by flow: navigation order, a transform glide, saved; ⌘Z and Undo take it back in one step", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
      timeout: 30_000,
    });
    await page.mouse.move(720, 880);
    expect(await places(page)).toEqual(START);

    await arrangeFromMenu(page);
    // The frames are at their new places at once; a transform carries them there (Dashboard is already in place).
    const glides = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) =>
        f.getAnimations().map((a) => ({
          props: Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k)),
          ms: (a.effect as KeyframeEffect).getTiming().duration,
        })),
      ),
    );
    expect(glides[0]).toEqual([]);
    for (const g of glides.slice(1)) expect(g).toEqual([{ props: ["transform"], ms: 320 }]);
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await expect(page.getByText("Arranged by flow")).toBeVisible();
    await expect.poll(savedPlaces).toEqual(ARRANGED);
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.id === "ed-arrange").length)).toBe(0);

    // ⌘Z: every frame back, in one step; a second ⌘Z has no arrange left to take back.
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => places(page)).toEqual(START);
    await expect.poll(savedPlaces).toEqual(START);

    // The toast's Undo does the same.
    await arrangeFromMenu(page);
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect.poll(() => places(page)).toEqual(START);
    await expect.poll(savedPlaces).toEqual(START);
  });
});

test.describe("reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("Arrange by flow: no glide, the frames are just there", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
      timeout: 30_000,
    });
    await page.mouse.move(720, 880);
    expect(await places(page)).toEqual(START);
    await arrangeFromMenu(page);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.id === "ed-arrange").length)).toBe(0);
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => places(page)).toEqual(START);
    await expect.poll(savedPlaces).toEqual(START);

    // A frame moved by hand after an arrange makes it no longer the last step: ⌘Z leaves the arrange alone.
    await arrangeFromMenu(page);
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await page.keyboard.press("Shift+Digit1");
    const head = (await page.locator('[data-frame="s3"]').getByTestId("editor-frame-header").boundingBox())!;
    await page.mouse.move(head.x + 20, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + 20, head.y + head.height / 2 + 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await places(page)).s3).not.toEqual(ARRANGED.s3);
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(300);
    expect((await places(page)).s2).toEqual(ARRANGED.s2);
  });
});

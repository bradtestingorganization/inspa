// V3-06 Left sidebar (master doc › Canvas screens › V3-06 LeftSidebar; #1089 P4): the rail and its panel are one
// island (`editor-side`). Opening a panel grows the island from the 44 px rail to rail + 1 px + the 248 px panel,
// revealed by clip-path; switching panels keeps the shape; one marker glides between rail buttons and one highlight
// glides through each list. Six panels on ⌘1 to ⌘6: Screens, Flows, Layers, Library, Checks, Decisions.
// examples/ledgerly with the real daemon and the FakeAgent (INSPA_AGENT=fake); T-LS-01/02 are unit tests
// (panels/store.test.ts, panels/geometry.test.ts) and T-LS-14 is in e2e/v3-motion.spec.ts.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const SCREENS = ["/dashboard", "/invoices", "/customers", "/settings", "/invoices/new", "/reports"];
const WORKSPACE = {
  schemaVersion: 2,
  screens: SCREENS.map((route, i) => ({
    id: `s${i + 1}`,
    route,
    label: route,
    viewport: "desktop",
    x: (i % 3) * 1440,
    y: Math.floor(i / 3) * 1000,
    w: 1280,
    h: 800,
  })),
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });
// The motion this board specifies is on (the config's default is reduced motion); T-LS-14's reduced run is in v3-motion.
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-left-sidebar-");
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

async function open(page: Page) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the defaults hold.
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, { timeout: 30_000 });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
};
const width = async (l: Locator) => (await box(l)).width;

test("T-LS-04: the rail is inside one island, 44 wide; ⌘1 grows it to 293 with Screens, ⌘1 again pulls it back", async ({ page }) => {
  await open(page);
  const side = page.getByTestId("editor-side");
  await expect(side.getByTestId("editor-rail")).toBeVisible();
  expect(Math.abs((await width(side)) - 44)).toBeLessThanOrEqual(1);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  await expect(side).toHaveAttribute("data-motion", "glide");
  await expect(side).toHaveAttribute("data-panel", "screens");
  expect(Math.abs((await width(side)) - 293)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("editor-panel").getByRole("heading", { name: "Screens" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "closed");
  await expect.poll(async () => Math.round(await width(side))).toBeLessThanOrEqual(45);
  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
});

test("T-LS-05: switching ⌘1 → ⌘3 keeps the island's width; one rail-active marker glides to Layers", async ({ page }) => {
  await open(page);
  const side = page.getByTestId("editor-side");
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  const widths = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const out: number[] = [];
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-testid="editor-side"]');
          if (el) out.push(el.getBoundingClientRect().width);
          if (out.length >= 10) return resolve(out);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.keyboard.press("ControlOrMeta+3");
  for (const w of await widths) expect(Math.abs(w - 293)).toBeLessThanOrEqual(1);
  await expect(side).toHaveAttribute("data-panel", "layers");
  const marker = side.locator('[data-glide="rail-active"]');
  await expect(marker).toHaveCount(1);
  await expect(async () => {
    const m = await box(marker);
    const b = await box(page.getByTestId("rail-layers"));
    expect(Math.abs(m.y - b.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.x - b.x)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
});

test("T-LS-06: one highlight glides through the Screens list; rows have no hover fill of their own", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  const list = page.getByTestId("screens-list");
  const rows = list.getByTestId("screens-row");
  await expect(rows).toHaveCount(SCREENS.length);
  const pill = list.locator('[data-glide="list-hover"]');
  for (const n of [2, 4]) {
    await rows.nth(n).hover();
    await expect(pill).toHaveCount(1);
    await expect(async () => {
      const done = await pill.evaluate((el) => el.getAnimations().every((a) => a.playState === "finished"));
      expect(done).toBe(true);
      const p = await box(pill);
      const r = await box(rows.nth(n));
      expect(Math.abs(p.y - r.y)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 3000 });
    const bg = await rows.nth(n).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(bg);
  }
});

test("T-LS-07: opening a panel never covers the selected frame: the camera makes room", async ({ page }) => {
  await open(page);
  // Fit all puts the left column of frames near the window's left edge, under where the panel opens.
  await page.mouse.click(720, 880);
  await page.keyboard.press("Shift+1");
  const frame = page.locator('[data-frame="s1"]');
  await frame.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  const side = page.getByTestId("editor-side");
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  await expect(async () => {
    const s = await box(side);
    const f = await box(frame.getByTestId("editor-frame-header"));
    expect(f.x).toBeGreaterThanOrEqual(s.x + s.width + 8);
  }).toPass({ timeout: 3000 });
});

test("T-LS-12: the panel's edge resizes it, snaps to 248 within 8 px, takes arrows and Home, and the width persists", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  const side = page.getByTestId("editor-side");
  await expect(side).toHaveAttribute("data-state", "open");
  const panel = page.getByTestId("editor-panel");
  const edge = page.getByTestId("editor-panel-edge");
  const drag = async (dx: number) => {
    const e = await box(edge);
    const x = e.x + e.width / 2;
    const y = e.y + e.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 3 });
    await page.mouse.move(x + dx, y, { steps: 3 });
    await page.mouse.up();
  };
  await drag(16);
  await expect(edge).toHaveAttribute("aria-valuenow", "264");
  await expect.poll(async () => Math.round(await width(panel))).toBe(264);
  // Within 8 px of 248 it glides home on release.
  await drag(-12);
  await expect(edge).toHaveAttribute("aria-valuenow", "248");
  await expect.poll(async () => Math.round(await width(panel))).toBe(248);
  await edge.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(edge).toHaveAttribute("aria-valuenow", "240");
  await page.keyboard.press("Home");
  await expect(edge).toHaveAttribute("aria-valuenow", "248");
  await drag(40);
  await expect(edge).toHaveAttribute("aria-valuenow", "288");
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, { timeout: 30_000 });
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("editor-panel-edge")).toHaveAttribute("aria-valuenow", "288");
});

test("V3-06: ⌘6 opens Decisions (Comments is not a rail panel)", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("rail-comments")).toHaveCount(0);
  await expect(page.getByTestId("rail-decisions")).toBeVisible();
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+6");
  const side = page.getByTestId("editor-side");
  await expect(side).toHaveAttribute("data-panel", "decisions");
  await expect(page.getByTestId("editor-panel").getByRole("heading", { name: "Decisions" })).toBeVisible();
  await expect(page.getByTestId("decisions-list").or(page.getByTestId("decisions-empty"))).toBeVisible();
});

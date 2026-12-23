// The inspector's Motion section on ledgerly (fake agent), with the Sidebar picked: hidden behind its + until something
// moves; an entrance, a hover effect and their timing land in Sidebar.css and show on the page; Replay plays them and
// writes nothing; each is one line in Your edits and one undo.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const CSS = "src/layout/Sidebar.css";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-motion-");
  seedWorkspace(app, {
    schemaVersion: 1,
    screens: [
      {
        id: "s1",
        route: "/",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 1040,
      },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

// The config asks for less motion; this is about motion.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

const read = () => readFileSync(join(designDir(app), CSS), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  await expect(page.frameLocator(IFRAME).locator(".sidebar__toggle")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 60_000 });
  await page.keyboard.press("e");
}

/** ⌘-clicks the sidebar's own padding: a plain click on what every page shares picks the page. */
async function selectSidebar(page: Page) {
  await expect(async () => {
    const f = await page.locator(IFRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await sidebar(page).evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + 10 };
    });
    await page.keyboard.up("Control");
    await page.mouse.move(5, 5);
    await page.keyboard.down("Control");
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "Sidebar", { timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
}

/** The Sidebar on the page. */
const sidebar = (page: Page) => page.frameLocator(IFRAME).locator(".sidebar");

test("an entrance and a hover effect: added, timed, replayed, listed, undone one at a time and removed", async ({ page }, info) => {
  test.setTimeout(300_000);
  await open(page);
  const start = read();
  await selectSidebar(page);

  // Only the + until it is asked for.
  await expect(page.getByTestId("editor-motion-add")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-motion-enter")).toHaveCount(0);
  await page.getByTestId("editor-motion-add").click();
  // Nothing takes the sidebar away, so leaving is said, not offered.
  await expect(page.getByTestId("editor-motion-exit-why")).toHaveText("Nothing on this page hides this, so it never leaves.");
  await expect(page.getByTestId("editor-motion-exit-look")).toHaveCount(0);
  expect(read()).toBe(start);

  await page.getByTestId("editor-motion-enter-look").selectOption({ label: "Slide up" });
  // The first change makes the design, which takes a while on a busy machine.
  await expect.poll(read, { timeout: 120_000 }).toContain("animation: appear-slide-up 400ms ease-out backwards;");
  await expect.poll(() => sidebar(page).evaluate((el) => getComputedStyle(el).animationName), { timeout: 60_000 }).toBe("appear-slide-up");
  const appears = read();

  await page.getByTestId("editor-motion-hover-look").selectOption({ label: "Lift" });
  await expect.poll(read, { timeout: 60_000 }).toMatch(/\.sidebar:hover \{\s+translate: 0 -2px;/);
  expect(read()).toContain("transition: all 200ms ease-out;");
  await expect(page.getByTestId("editor-motion-smooth-what")).toHaveValue("all", { timeout: 60_000 });
  const hovers = read();

  const time = page.getByTestId("editor-motion-enter-time");
  await time.fill("0.9s");
  await time.press("Enter");
  await expect.poll(read, { timeout: 60_000 }).toContain("animation: appear-slide-up 900ms ease-out backwards;");
  await page.getByTestId("editor-motion").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("motion.png") });

  // Replay starts it over and writes nothing.
  const written = read();
  await expect.poll(() => sidebar(page).evaluate((el) => getComputedStyle(el).animationDuration), { timeout: 60_000 }).toBe("0.9s");
  // The edit plays itself once, 700 ms after it is saved; past that, only Replay can start it.
  await page.waitForTimeout(900);
  await expect.poll(() => sidebar(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  await sidebar(page).evaluate((el) => el.addEventListener("animationstart", (e) => (el.dataset.played = (e as AnimationEvent).animationName)));
  await page.getByTestId("editor-motion-enter-replay").click();
  await expect(sidebar(page)).toHaveAttribute("data-played", "appear-slide-up");
  await expect.poll(() => sidebar(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  await page.getByTestId("editor-motion-hover-replay").click();
  await expect.poll(() => sidebar(page).evaluate((el) => getComputedStyle(el).translate)).toBe("0px -2px");
  await expect.poll(() => sidebar(page).evaluate((el) => getComputedStyle(el).translate)).toBe("none");
  expect(read()).toBe(written);

  // One undo each, the last first.
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(read, { timeout: 60_000 }).toBe(hovers);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(read, { timeout: 60_000 }).toBe(appears);
  await expect(page.getByTestId("editor-motion-hover-look")).toHaveValue("none", { timeout: 60_000 });

  await page.getByTestId("editor-motion-remove").click();
  await expect.poll(read, { timeout: 60_000 }).toBe(start);
  await expect(page.getByTestId("editor-motion-add")).toBeVisible();
});

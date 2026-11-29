// Playwright project `live-mark` (derived from this file, see e2e/projects.mjs): the top bar's live mark is the inspa mark (#133): ink spiral at rest, a still spark spiral while the fake agent works (#570: no mark spins), back to ink when it lands, in light, dark and reduced motion; starts `inspa` itself
//
// E2E for #133 (master doc › DS-Canvas › The live mark), with the fake agent held (INSPA_FAKE_HOLD_FILE,
// e2e/fake-hold.ts) so the running state can be looked at: select the Status header, prompt, Apply →
// while the run is held the top bar's mark is busy, its spiral (::after) is painted with the spark gradient
// and stays still (29 Nov rule, #570: the mark never spins as a whole), and so does the frame (::before) → release → the edit
// lands, the spiral is ink again and still. Dark shows the on-dark frame; reduced motion keeps the spark
// spiral but still. INSPA_E2E_VIDEO=1 records a video of each run (for the polish evidence on the PR).
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const DONE_MS = 60_000;
const REL = "src/billing/InvoiceTable.tsx";

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });
if (process.env.INSPA_E2E_VIDEO) test.use({ video: { mode: "on", size: { width: 1280, height: 720 } } });

// Each test edits a fresh copy of the demo app with its own `inspa`, so every run starts from the same file.
test.beforeEach(async () => {
  app = makeDemoCopy(".e2e-live-mark-");
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  inspa = undefined;
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The computed style of the mark's frame (::before) and spiral (::after). */
async function paint(mark: Locator) {
  return mark.evaluate((el) => {
    const of = (pseudo: string) => {
      const s = getComputedStyle(el, pseudo);
      return { animation: s.animationName, duration: s.animationDuration, image: s.backgroundImage, color: s.backgroundColor, transform: s.transform };
    };
    return { frame: of("::before"), spiral: of("::after") };
  });
}

/** Run one held edit and check the mark through it. */
async function runOnce(page: Page, opts: { frameInk: string; moving: boolean; prompt: string }) {
  hold!.hold();
  await page.goto(new URL("/?view=editor", baseUrl).toString());
  const mark = page.getByTestId("inspa-home").locator(".ip-live");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const status = frame.getByRole("columnheader", { name: "Status" });
  await expectInApp(page, () => expect(status).toBeVisible({ timeout: 30_000 }));

  // Ready: the framed spiral in ink, still.
  await expect(mark).toHaveAttribute("data-state", "ok", { timeout: 30_000 });
  const rest = await paint(mark);
  expect(rest.frame.image, "the frame is the brand art").toContain(opts.frameInk);
  expect(rest.spiral.image).toBe("none");
  expect(rest.spiral.animation).toBe("none");

  await expect(async () => {
    await status.click();
    await expect(page.getByTestId("selection-chip")).toContainText(REL, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel("Describe the change").fill(opts.prompt);
  await page.getByRole("button", { name: "Apply", exact: true }).click();

  // Working: the spiral takes the spark gradient; the frame never moves. Rule (29 Nov, DS-Canvas › The live mark,
  // #570): no rendered mark spins as a whole. This mask-drawn spiral can't wind its line (the kit's .v-mark SVG does),
  // so it stays a still spark spiral in every mode until #562 retires it.
  await expect(mark).toHaveAttribute("data-state", "busy", { timeout: 30_000 });
  const busy = await paint(mark);
  expect(busy.spiral.image).toMatch(/^linear-gradient\(/);
  expect(busy.frame.animation).toBe("none");
  expect(busy.frame.transform).toBe("none");
  expect(busy.spiral.animation, "the spiral never spins as a whole").toBe("none");
  expect(busy.spiral.transform).toBe("none");
  await page.waitForTimeout(400);
  const later = await paint(mark);
  expect(later.spiral.transform, "the spiral stays still").toBe("none");
  expect(later.spiral.image, opts.moving ? "still spark-coloured" : "reduced motion: still spark-coloured").toMatch(/^linear-gradient\(/);
  await page.waitForTimeout(1200); // a little of the working state, for the video

  // Landed: back to ink, still.
  hold!.release();
  await expect(mark).not.toHaveAttribute("data-state", "busy", { timeout: DONE_MS });
  await expect(mark, "the edit landed").toHaveAttribute("data-state", "ok");
  const after = await paint(mark);
  expect(after.spiral.image).toBe("none");
  expect(after.spiral.animation).toBe("none");
  expect(after.spiral.color).toBe(rest.spiral.color);
  await page.waitForTimeout(600);
}

test("light: the spiral takes the spark colours while the agent works, never spins, and settles back to ink", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await runOnce(page, { frameInk: "%231c1b18", moving: true, prompt: "make this text red" });
});

test("dark: the on-dark art, and the same still spark spiral", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await runOnce(page, { frameInk: "%23f2f0ea", moving: true, prompt: "make this text bold" });
});

test("reduced motion: the spark spiral stays still while the agent works", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await runOnce(page, { frameInk: "%231c1b18", moving: false, prompt: "make this text larger" });
});

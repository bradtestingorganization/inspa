// Playwright project `explore-pile` (derived from this file, see e2e/projects.mjs): the options you didn't pick stay
// findable (DX-8, #1313; master doc › V3-08 "Explore pile", MO-CM-14, PF-Explore Decide), on examples/ledgerly with
// INSPA_AGENT=fake:
//   1. ×3 → pick B: within 1 s of the pick landing the Invoices frame carries `explore-pile` "2 explore drafts"; 10 s
//      later (page time, on Playwright's fake clock: no 10 s of wall time) it is still there. The losers travelled
//      into it (data-folding while they did).
//   2. Click it: A and C come in beside the frame with their Rejected chips and the pick's reason; Screens › Drafts is
//      on. Esc folds them back.
//   3. Reload: the chip is still there (it reads the explore ref). Throw both away: the chip goes.
//   4. Nothing reaches the working tree: the losers are on the explore ref only, never in inspa/drafts/.
// Screenshots of the folded and unfolded pile, light and dark, go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
const FRAME = `[data-frame="s1"] iframe.ed-app`;

// The fold is motion: this spec plays it (the shared config reduces motion for every other spec).
test.use({ contextOptions: { reducedMotion: "no-preference" }, video: "on" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-pile-");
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

/** One MessageChannel round trip (not a timer, so the fake clock doesn't hold it): React renders what a timer did. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      }),
  );

async function open(page: Page) {
  // The fake clock goes in before the page loads, so every timer the editor makes runs on it (time still flows
  // normally until the spec fast-forwards it).
  await page.clock.install();
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
}

/** Selects a StatusPill in the Invoices frame (as v3-composer.spec.ts does). */
async function selectPill(page: Page) {
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(FRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(FRAME)
      .locator(".invoice-table .pill--overdue")
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 8, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("composer-target")).toHaveText("StatusPill", { timeout: 15_000 });
}

const pile = (page: Page) => page.locator('[data-frame="s1"]').getByTestId("explore-pile");
const losers = (page: Page) => page.locator('[data-frame^="explore:"]');

test("DX-8: a pick's losers fold into the explore pile chip, unfold beside the frame, survive a reload, go when thrown away", async ({
  page,
  request,
}, info) => {
  test.setTimeout(360_000);
  await open(page);

  // 1. ×3 → pick B.
  await selectPill(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Three takes on a denser table");
  await page.keyboard.press("ControlOrMeta+Enter");
  const strip = page.getByTestId("composer-decide");
  await expect(strip).toBeVisible({ timeout: 180_000 });
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(3, { timeout: 60_000 });
  await page.mouse.click(5, 450);
  await page.keyboard.press("2");
  await expect(strip.getByTestId("composer-decide-option").nth(1)).toHaveAttribute("aria-checked", "true");
  const continued = page.waitForResponse((r) => r.url().endsWith("/api/variants/continue") && r.request().method() === "POST", { timeout: 180_000 });
  // The fold lives ~220 ms per loser, shorter than Playwright's server-side poll (it backs off to 500 ms), so under CPU
  // throttle a poll can step over it (#1603). A MutationObserver in the page sees the attribute the moment flipPick sets
  // it; flipPick sets it before the option frames go, so once they are gone the flag is final.
  await page.evaluate(() => {
    const w = window as unknown as { __inspaFolded?: boolean };
    w.__inspaFolded = false;
    const seen = new MutationObserver((records) => {
      for (const m of records)
        if (m.target instanceof HTMLElement && m.target.matches('[data-frame^="option-"][data-folding]')) {
          w.__inspaFolded = true;
          seen.disconnect();
          return;
        }
    });
    seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-folding"] });
  });
  await page.keyboard.press("Enter");
  expect((await continued).ok()).toBe(true);
  const landed = Date.now();
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 1000 });
  info.annotations.push({ type: "pile-after-pick-ms", description: String(Date.now() - landed) });
  await expect(page.locator('[data-frame^="option-"]')).toHaveCount(0, { timeout: 10_000 });
  const folded = await page.evaluate(() => (window as unknown as { __inspaFolded?: boolean }).__inspaFolded);
  expect(folded, "the losers travel into the chip (data-folding)").toBe(true);
  await expect(losers(page)).toHaveCount(0);
  // The camera came back to the Invoices frame with the pick (MO-CM-14), so the chip is on screen.
  await expect(pile(page)).toBeInViewport();
  await page.screenshot({ path: info.outputPath("pile-folded-light.png") });
  // At rest (pointer off the frame, nothing selected) it stays: the losers are findable 10 s on. fastForward fires
  // every timer due in those 10 s of page time without waiting them out (runFor would replay each of the editor's
  // frames and intervals one by one, which costs most of the 10 s it saves).
  await page.mouse.move(720, 880);
  await page.clock.fastForward(10_000);
  await settle(page);
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 1000 });
  await expect(pile(page)).toBeVisible();

  // 2. Click it: A and C beside the frame, Rejected with the pick's reason; Screens › Drafts on. Esc folds them.
  await pile(page).click();
  await expect(pile(page)).toHaveAttribute("aria-expanded", "true");
  await expect(losers(page)).toHaveCount(2, { timeout: 15_000 });
  for (const l of await losers(page).all()) {
    const chip = l.getByTestId("editor-frame-rejected");
    await expect(chip).toHaveText("Rejected");
    expect(await chip.getAttribute("title")).toMatch(/Lost/);
    await expect.poll(() => l.getByTestId("editor-frame-body").evaluate((el) => getComputedStyle(el).opacity)).toBe("0.6");
  }
  // Beside the frame: right of it and top-aligned, measured in one frame (the camera may still be easing out).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = document.querySelector('[data-frame="s1"]')!.getBoundingClientRect();
        const ls = Array.from(document.querySelectorAll('[data-frame^="explore:"]'), (el) => el.getBoundingClientRect());
        return ls.length === 2 && ls.every((b) => b.left > s.right && Math.abs(b.top - s.top) <= 8);
      }),
    )
    .toBe(true);
  // The camera eased out to take in the frame and its pile: both losers are on screen.
  for (const l of await losers(page).all()) await expect(l).toBeInViewport({ ratio: 0.5 });
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("screens-filter-drafts")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+1");
  await page.screenshot({ path: info.outputPath("pile-unfolded-light.png") });
  const chipColours = () => pile(page).evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).backgroundColor}`);
  const lightColours = await chipColours();
  await page.emulateMedia({ colorScheme: "dark" });
  // Shoot once the chip wears the dark tokens and the OS-theme crossfade (MO-TH-1) has played out.
  await expect.poll(chipColours).not.toBe(lightColours);
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity));
  await page.screenshot({ path: info.outputPath("pile-unfolded-dark.png") });
  await page.mouse.click(5, 450);
  await page.keyboard.press("Escape");
  await expect(losers(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(pile(page)).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({ path: info.outputPath("pile-folded-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });

  // 4. Nothing reaches the working tree: the losers are on the explore ref, not in inspa/drafts/.
  expect(existsSync(path.join(app, "inspa", "drafts"))).toBe(false);
  const refs = git(app, "for-each-ref", "--format=%(refname)", "refs/inspa/explore/");
  expect(refs.trim()).not.toBe("");
  const status = git(app, "status", "--porcelain");
  expect(status).not.toMatch(/inspa\/drafts\//);

  // 3. Reload: the chip reads the explore ref, so it's still there.
  await page.reload();
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(pile(page)).toHaveText("2 explore drafts", { timeout: 30_000 });
  // Throw both away: the chip goes.
  const headers = { origin: new URL(baseUrl).origin, "content-type": "application/json" };
  const drafts = (await (await request.get(new URL("/api/explore-drafts", baseUrl).toString())).json()) as { drafts: { id: string; rejected?: unknown }[] };
  const rejected = drafts.drafts.filter((d) => d.rejected);
  expect(rejected).toHaveLength(2);
  for (const d of rejected) {
    const res = await request.delete(new URL(`/api/explore-drafts/${d.id}`, baseUrl).toString(), { headers, data: {} });
    expect(res.status(), await res.text()).toBe(200);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("inspa:drafts-changed")));
  await expect(pile(page)).toHaveCount(0, { timeout: 15_000 });
});

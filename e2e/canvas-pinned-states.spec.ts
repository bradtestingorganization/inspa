// Playwright project `canvas-pinned-states` (derived from this file, see e2e/projects.mjs): pinned states on the canvas home (#234): open "New invoice" on Invoices, Pin this state, name it, and a frame named so sits in the screen's state row, restored by the (fake) overlay; undo removes it; starts `inspa` itself
//
// E2E for "States are frames", editor side (#234), on the invoices example:
//   - the app frames get the fake state overlay (`fakeStateOverlay` below): the
//     real overlay can't capture or restore states yet (the engine lane's half), so the fake answers
//     `inspa:capture-state` with the buttons clicked since load, and `inspa:restore-state` by clicking them again;
//   - "New invoice" is clicked in the Invoices frame, then the screen's ⋯ › "Pin this state…" offers
//     "Invoices · New invoice" as the name; the designer names it, and a frame named so sits beside Invoices,
//     in its state row, live on /invoices once the overlay says the state is restored;
//   - Undo removes it.
// Not covered here: the pin surviving a reload of the daemon. Core's workspace parser (engine lane) doesn't keep
// `screens[].pinned` yet; the editor's side of the reload is the unit test Canvas.pinned.test.tsx.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Invoices" },
    { id: "s2", route: "/dashboard", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-pinned-");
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

/**
 * The fake state overlay, run inside every app frame (packages/ui/src/stateRecipe.ts has the messages; the
 * jsdom twin is packages/ui/src/MockStateOverlay.ts). Self-contained (Playwright sends its source). It records
 * the buttons clicked since load; the recipe is that list and the title is the open dialog's (else the last
 * button's text). Restore clicks them again (each gets a few seconds to render) and fails when one isn't there.
 */
function fakeStateOverlay(): void {
  if (window === window.top) return;
  const VERSION = 1;
  const clicks: string[] = [];
  const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  document.addEventListener(
    "click",
    (e) => {
      const b = (e.target as Element | null)?.closest?.("button, [role=button], a");
      const t = text(b ?? null);
      if (t) clicks.push(t);
    },
    true,
  );
  const findButton = (t: string) => Array.from(document.querySelectorAll("button, [role=button], a")).find((el) => text(el) === t) as HTMLElement | undefined;
  window.addEventListener("message", (e) => {
    const m = e.data as { type?: unknown; version?: unknown; id?: unknown; recipe?: unknown } | null;
    if (!m || typeof m !== "object" || m.version !== VERSION || typeof m.id !== "string" || !e.source) return;
    const answer = (data: object) => (e.source as Window).postMessage({ version: VERSION, id: m.id, ...data }, "*");
    if (m.type === "inspa:capture-state") {
      const dialog = document.querySelector("[role=dialog], [role=alertdialog], dialog[open]");
      const title = dialog?.getAttribute("aria-label") || text(dialog?.querySelector("h1, h2, h3") ?? null) || clicks[clicks.length - 1] || "";
      if (!clicks.length && !dialog) answer({ type: "inspa:state-captured", ok: false, reason: "Nothing is open on this page." });
      else answer({ type: "inspa:state-captured", ok: true, recipe: { fake: 1, clicks: [...clicks] }, title, url: location.href });
    } else if (m.type === "inspa:restore-state") {
      const r = m.recipe as { fake?: unknown; clicks?: unknown } | null;
      const steps = r && r.fake === 1 && Array.isArray(r.clicks) ? (r.clicks as unknown[]).filter((x): x is string => typeof x === "string") : null;
      if (!steps) return answer({ type: "inspa:state-restored", ok: false, reason: "That recipe isn't one this overlay made." });
      // The app may still be rendering when its overlay says ready: each button gets a few seconds to appear.
      const replay = (i: number, waited: number): void => {
        if (i >= steps.length) return answer({ type: "inspa:state-restored", ok: true });
        const b = findButton(steps[i]!);
        if (b) {
          b.click();
          return replay(i + 1, 0);
        }
        if (waited >= 5000) return answer({ type: "inspa:state-restored", ok: false, reason: `"${steps[i]}" isn't on this page any more.` });
        setTimeout(() => replay(i, waited + 100), 100);
      };
      replay(0, 0);
    }
  });
}

const screen = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);
const pinned = (page: Page, id: string) => page.locator(`[data-testid="canvas-pinned"][data-of="${id}"]`);

test("pin an open modal as a named frame beside its screen; undo removes it", async ({ page }) => {
  test.setTimeout(240_000);
  // Every app frame gets the fake state overlay (the editor's own page is the top window: it skips it).
  await page.addInitScript(fakeStateOverlay);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  const app = screen(page, "s1").frameLocator("iframe");
  await expect(app.getByRole("table")).toBeVisible({ timeout: 30_000 });

  await test.step('open "New invoice" on Invoices, Pin this state, name it', async () => {
    // The canvas shields its frames from clicks: the click goes to the app's button directly.
    await app.getByRole("button", { name: "New invoice" }).first().dispatchEvent("click");
    await screen(page, "s1").getByTestId("canvas-screen-title").click({ position: { x: 6, y: 6 } });
    await menuClick(screen(page, "s1").getByTestId("canvas-pin-state"), "screen-more-s1");
    const name = page.getByTestId("pin-state-name");
    await expect(name).toHaveValue("Invoices · New invoice", { timeout: 15_000 });
    await name.fill("Invoices · New invoice modal");
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "canvas-pin-state-dialog.png") });
    await page.getByTestId("pin-state-submit").click();
    await expect(page.getByTestId("pin-state")).toHaveCount(0);
  });

  await test.step("a frame named so sits beside Invoices, in its state row, restored live", async () => {
    await expect(pinned(page, "s1")).toHaveCount(1);
    await expect(pinned(page, "s1").getByTestId("canvas-pinned-label")).toHaveText("Invoices · New invoice modal");
    await expect(pinned(page, "s1").getByTestId("canvas-pinned-title")).toContainText("/invoices");
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    const parent = (await screen(page, "s1").locator(".ip-screen-body").boundingBox())!;
    const frame = (await pinned(page, "s1").locator(".ip-screen-body").boundingBox())!;
    expect(frame.x).toBeGreaterThan(parent.x + parent.width);
    expect(Math.abs(frame.y - parent.y)).toBeLessThan(2);
    expect(frame.width / parent.width).toBeCloseTo(0.5, 1);
    // The screen the row would cover moved past it.
    const other = (await screen(page, "s2").locator(".ip-screen-body").boundingBox())!;
    expect(other.x).toBeGreaterThan(frame.x + frame.width);
    // The frame loads /invoices and the overlay replays the recipe: then it shows, not before.
    await expect(pinned(page, "s1")).toHaveAttribute("data-restore", "restored", { timeout: 60_000 });
    await expect(pinned(page, "s1").getByTestId("canvas-pinned-live")).toHaveAttribute("src", /\/invoices$/);
    await expect(pinned(page, "s1").getByTestId("canvas-pinned-live")).not.toHaveAttribute("data-loading", /.*/);
    // Close the zoom menu for the picture.
    if ((await page.getByRole("button", { name: "Zoom to fit" }).count()) > 0) await page.keyboard.press("Escape");
    await test.info().attach("canvas-pinned-state.png", { body: await page.screenshot(), contentType: "image/png" });
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "canvas-pinned-state.png") });
  });

  await test.step("undo removes it", async () => {
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(pinned(page, "s1")).toHaveCount(0);
    await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  });
});

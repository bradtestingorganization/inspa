// Shared helpers for the specs that start `inspa` themselves (edit-loop, full-loop):
// a throwaway git copy of the demo, the `inspa` process, and cleanup that works on every OS
// (those live in inspa-process.ts, re-exported here), plus the Playwright helpers below.
import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_FRAME } from "./inspa-process.ts";

export * from "./inspa-process.ts";
// "X is still there after N s" on the page clock instead of a fixed sleep (#1495).
export * from "./clock.ts";

/**
 * Retry an assertion on the app iframe, reloading the iframe after each failed attempt (#298).
 * On a loaded shared CI machine Vite sometimes misses or delays the first render or the hot
 * update after a file write; a reload renders whatever the file on disk says now. Give each
 * attempt its own timeout inside `assertion`; `total` bounds all attempts together.
 * `frame` is the iframe's selector on the Inspa page: the app frame by default, or a
 * breakpoint frame, a variant preview tile, a full-screen option.
 */
export async function expectInApp(page: Page, assertion: () => Promise<unknown>, total = 120_000, frame: string = APP_FRAME): Promise<void> {
  // Only reload a frame that has finished loading and still fails the assertion (#484). Under heavy
  // load one full Vite page load (a module graph of hundreds of requests) can take longer than an
  // attempt; reloading it then threw that progress away every attempt, and the frame never rendered
  // within the whole budget (edit-loop board view: 110s of Customer-header retries). A frame that
  // is still loading gets the next attempt to finish, unless it has been loading for FRAME_STUCK_MS.
  let lastReload = Date.now(); // the caller (page.goto, a file write) just started a load
  try {
    await expect(async () => {
      try {
        await assertion();
      } catch (err) {
        const ready = await frameReadyState(page, frame);
        if (ready === "complete" || Date.now() - lastReload > FRAME_STUCK_MS) {
          await reloadFrame(page, frame);
          lastReload = Date.now();
        }
        throw err;
      }
    }).toPass({ timeout: total });
  } catch (err) {
    // Say what the frame showed when it gave up (#484): CI keeps only the log, not the trace.
    const state = await describeFrame(page, frame);
    await test
      .info()
      .attach("app-frame-on-failure.png", { body: await page.screenshot({ timeout: 5_000 }).catch(() => Buffer.from("")), contentType: "image/png" })
      .catch(() => {});
    if (err instanceof Error) err.message += `\n\nApp frame ${frame} when it gave up: ${state}`;
    throw err;
  }
}

/** How long expectInApp lets a frame keep loading before it reloads it anyway (a hung navigation). */
export const FRAME_STUCK_MS = 60_000;

/**
 * The iframe's `document.readyState`, or "unknown" when its document doesn't answer within a few
 * seconds (mid-navigation: no execution context yet, or hung). Never waits longer than that.
 */
export async function frameReadyState(page: Page, frame: string = APP_FRAME): Promise<DocumentReadyState | "unknown"> {
  return page
    .frameLocator(frame)
    .locator("html")
    .evaluate(() => document.readyState, undefined, { timeout: 3_000 })
    .catch(() => "unknown" as const);
}

/** One line on what the iframe at `frame` shows right now: its src, its document's URL, readyState and text. */
export async function describeFrame(page: Page, frame: string = APP_FRAME): Promise<string> {
  const count = await page
    .locator(frame)
    .count()
    .catch(() => -1);
  if (count < 1) return `no such iframe (count ${count})`;
  const src = await page
    .locator(frame)
    .first()
    .getAttribute("src", { timeout: 2_000 })
    .catch((e: Error) => `? (${e.message.split("\n")[0]})`);
  const inside = await page
    .frameLocator(frame)
    .locator("html")
    .evaluate(
      () => ({ href: location.href, readyState: document.readyState, text: (document.body?.innerText ?? "").replace(/\s+/g, " ").slice(0, 300) }),
      undefined,
      { timeout: 3_000 },
    )
    .then((d) => `document ${d.href} readyState=${d.readyState} text="${d.text}"`)
    .catch((e: Error) => `document did not answer (${e.message.split("\n")[0]})`);
  return `${count} iframe(s), src=${src}; ${inside}`;
}

/**
 * Reload the iframe at `frame`, never waiting more than a few seconds. First from inside
 * (keeps the app's current route); if its document doesn't answer (still loading, or hung
 * under load: a bare locator evaluate would wait for the whole test timeout and eat every
 * retry), re-set the iframe's src from the Inspa page instead.
 */
export async function reloadFrame(page: Page, frame: string = APP_FRAME): Promise<void> {
  const inside = await page
    .frameLocator(frame)
    .locator("html")
    .evaluate(() => location.reload(), undefined, { timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (inside) return;
  await page
    .locator(frame)
    .first()
    .evaluate(
      (el) => {
        const f = el as HTMLIFrameElement;
        const src = f.src;
        f.src = src; // setting src, even to the same URL, navigates the frame again
      },
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => {});
}

/**
 * The file's text, or "" once it's gone. For `expect.poll` on a temp demo file: if a step times
 * out, afterAll removes the temp dir while the poll may still be reading it, and an ENOENT there
 * would hide the real failure (#298).
 */
export function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * Click `target` in the app iframe until the Inspa selection chip contains `chip` (the overlay may
 * still be connecting, so the first clicks can miss). Used by the nudge, box-model and asset-drop specs.
 */
export async function selectInApp(page: Page, target: Locator, chip: string, total = 30_000): Promise<void> {
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText(chip, { timeout: 1000 });
  }).toPass({ timeout: total });
}

/**
 * Workspace panels a spec can open, and the tab that holds each. Since Three Levels (ui-revamp §10) the left
 * panel has two tabs (Layers, and System with Tokens and components / Library views), Pages opens from the
 * breadcrumb's page button, and the right panel has two tabs (Design, Changes) with the composer docked under
 * both. Specs keep asking for panels by what they hold (#950).
 */
export const PANELS = {
  layers: "Layers",
  components: "System",
  library: "System",
  pages: "Pages",
  prompt: "Changes",
  inspector: "Design",
  history: "Changes",
} as const;
export type PanelName = keyof typeof PANELS;

/** The control that opens panel `name`: its tab, or for Pages the breadcrumb's page button. */
export function panelTab(page: Page, name: PanelName): Locator {
  if (name === "pages") return page.getByTestId("current-route");
  return page.getByRole("tab", { name: PANELS[name] });
}

/**
 * Open panel `name`: click its control until it's selected (a click during a re-render can miss),
 * then wait until the panel it controls is visible. Inside System, also choose the view.
 */
export async function openPanel(page: Page, name: PanelName, total = 30_000): Promise<void> {
  const tab = panelTab(page, name);
  if (name === "pages") {
    await expect(async () => {
      await tab.click({ timeout: 5_000 });
      await expect(page.getByRole("button", { name: "Back to Layers" })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: total });
    return;
  }
  await expect(async () => {
    await tab.click({ timeout: 5_000 });
    await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 2_000 });
  }).toPass({ timeout: total });
  const panel = await tab.getAttribute("aria-controls");
  if (panel) await expect(page.locator(`[id="${panel}"]`)).toBeVisible();
  // The System tab shows tokens and components together; Library is its other view (only when the project has one).
  if (name === "library") {
    const view = page.getByRole("group", { name: "System view" }).getByRole("button", { name: "Library", exact: true });
    await expect(async () => {
      await view.click({ timeout: 5_000 });
      await expect(view).toHaveAttribute("aria-pressed", "true", { timeout: 2_000 });
    }).toPass({ timeout: total });
  }
}

/**
 * Ink menus (the frame header's viewport, theme, data and check menus, the top bar's view menu, a change's
 * actions, the chip's More) keep their controls mounted while closed. Open the menu a control lives in, if it
 * is not showing, so it can be used.
 */
export async function reveal(target: Locator, menu?: string): Promise<void> {
  const t = target.first();
  if (menu) {
    // A closed menu's controls are not in the accessibility tree, so a role locator can't find them yet:
    // open the menu by its test id first.
    const trigger = t.page().getByTestId(menu);
    await trigger.waitFor({ state: "visible", timeout: 30_000 });
    // A menu closes when the window loses focus (a frame that is still loading can take it), so open and
    // check until the control shows.
    await expect(async () => {
      if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
      await t.waitFor({ state: "visible", timeout: 1_500 });
    }).toPass({ timeout: 20_000 });
    return;
  }
  await t.waitFor({ state: "attached", timeout: 30_000 });
  if (await t.isVisible()) return;
  await t.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ip-menu ")][1]/button[contains(@class, "ip-menu-trigger")]').click();
  await t.waitFor({ state: "visible", timeout: 5_000 });
}

/** Click a control that may be inside a closed Ink menu. */
export async function menuClick(target: Locator, menu?: string): Promise<void> {
  await reveal(target, menu);
  await target.first().click();
}

/**
 * Ink v8: a change in Changes shows the prototype's card; its timing, before and after, the agent's log and the files
 * are behind Details. Open change `n`'s details (once; a second call leaves them open).
 */
export async function openChangeDetails(page: Page, n: number): Promise<void> {
  const btn = page.getByTestId(`history-details-${n}`);
  await btn.waitFor({ state: "visible", timeout: 30_000 });
  if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
}

/** Open component `name` from the System tab: search for it (its folder may be collapsed), then click its row. */
export async function openSystemComponent(page: Page, name: string): Promise<void> {
  await page.getByPlaceholder("Search tokens and components").fill(name);
  await page.locator(`[data-component="${name}"]`).first().click({ timeout: 10_000 });
}

/** Select token `name` in the System tab: its row opens the detail with Use in prompt, Change, Rename and Where used. */
export async function openToken(page: Page, name: string): Promise<void> {
  const row = page.locator(`[data-token="${name}"]`);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await expect(page.getByRole("region", { name: `${name} details` })).toBeVisible();
}

/** Ink select (InkSelect): open the field named `label` inside `scope`, then pick the item named `item` from its menu. */
export async function pickInkSelect(scope: Page | Locator, label: string, item: string): Promise<void> {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await scope
    .getByRole("button", { name: new RegExp(`^${esc}(\\s|$)`) })
    .first()
    .click();
  await scope
    .getByRole("group", { name: `${label} menu` })
    .getByRole("button", { name: item, exact: true })
    .click();
}

/** Like openChangeDetails, for a change that is listed twice in Changes (grouped by design system / screen): the first entry. */
export async function openChangeDetailsFirst(page: Page, n: number): Promise<void> {
  const btn = page.getByTestId(`history-details-${n}`).first();
  await btn.waitFor({ state: "visible", timeout: 30_000 });
  if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
}

/** The Library's tiles for putting a component on a page (⌘4 › Button › Put it on a page); resolves with Button's tile. */
export async function openInsert(page: Page): Promise<Locator> {
  await page.keyboard.press("ControlOrMeta+4");
  await page.getByTestId("library-components").first().click();
  await page.locator('[data-testid="library-row"][data-name="Button"]').click();
  await page.getByRole("button", { name: "Put it on a page" }).click();
  const card = page.getByTestId("editor-panel").locator('[data-testid="library-card"][data-name="Button"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

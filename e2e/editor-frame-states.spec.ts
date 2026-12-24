// Playwright project `editor-frame-states` (derived from this file, see e2e/projects.mjs): the state chip and its menu
// (#560 FR-3; master doc › E04 Frames, anatomy callout 2) on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. the chip shows the state showing and how many states there are;
//   2. the menu lists the states, fixtures first, with the current one marked;
//   3. picking Empty changes only that frame (its neighbour is unchanged), and it survives a reload;
//   4. → then ← cycle the selected frame's states;
//   5. ⌘⇧S pins the selected frame's state (FR-10): a Pinned frame that survives a reload, and a replay that breaks
//      says "Couldn't reach this state" with Re-record, which records the same pin again (no new pin);
//   6. the pin is listed under Pinned in the screen's state menu, after the fixtures; picking it restores it in that
//      frame only (not saved), and picking a fixture again drops it.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-states-");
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

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const chip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-state");
/** V3-02 T-CV-07: a frame's header chips are hidden at rest and show on hover; hover its header lane. */
const showChips = (page: Page, id: string) =>
  frame(page, id)
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
const iframeSrc = (page: Page, id: string) => frame(page, id).locator("iframe").getAttribute("src");

const savedScreen = (id: string) => {
  const doc = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; dataState?: string; states?: string[] }>;
  };
  return doc.screens.find((s) => s.id === id)!;
};

async function open(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  // Fit both frames, and wait for the app to declare its fixture states (Ledgerly: ?state=empty|error) in inspa:ready.
  await page.keyboard.press("Shift+!");
  // With Move, a picked page has a checkbox in the place of its chips.
  await page.keyboard.press("e");
  await expect(chip(page, "s2").locator(".c")).toHaveText("· 1 of 5", {
    timeout: 30_000,
  });
}

/** The ids of the menu's state rows, in order, and which group each sits in. */
async function menuRows(page: Page) {
  const menu = page.getByTestId("editor-frame-state-menu");
  await expect(menu).toBeVisible();
  return menu.locator('[role="menuitemradio"]').evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute("data-item"),
      group: el.closest("[data-group]")?.getAttribute("data-group"),
      on: el.getAttribute("aria-checked") === "true",
      text: el.querySelector("span:not(.v-tn):not(.r)")?.textContent,
    })),
  );
}

test("the chip's count never jumps while the app loads: no count until its states are known, then 1 of 5 (AU-14, #1450)", async ({ page }) => {
  // Record every count any state chip shows, from the first paint (before a frame has said inspa:ready).
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __chipCounts: string[] }).__chipCounts = seen;
    const look = () => {
      for (const el of Array.from(document.querySelectorAll('[data-frame="s2"] [data-testid="editor-frame-state"]'))) {
        const t = el.querySelector(".c")?.textContent?.trim() ?? "(none)";
        if (seen.at(-1) !== t) seen.push(t);
      }
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await open(page);
  const seen = await page.evaluate(() => (window as unknown as { __chipCounts: string[] }).__chipCounts);
  // The chip may first show no count; once it shows one, it is the whole list's.
  expect(seen.filter((t) => t !== "(none)")).toEqual(["· 1 of 5"]);
  expect(seen.at(-1)).toBe("· 1 of 5");
});

test("the chip shows the state and the count; the menu lists fixtures first and marks the current one", async ({ page }) => {
  await open(page);
  const c = chip(page, "s2");
  await expect(c).toHaveAttribute("data-state", "");
  await expect(c).toContainText("Normal");
  // AU-4 (#1193): the state and its place, "Normal · 1 of 5", never "Normal 5".
  await expect(c.locator(".c")).toHaveText("· 1 of 5");
  await expect(c).toHaveAttribute("aria-label", "State: Normal · 1 of 5");

  await showChips(page, "s2");
  await c.click();
  const rows = await menuRows(page);
  // Ledgerly declares empty and error; the held request states follow. No pinned states are fed yet (FR-10).
  expect(rows.map((r) => r.id)).toEqual(["", "empty", "loading", "error", "request-error"]);
  expect(rows.map((r) => r.text)).toEqual(["Normal", "Empty", "Loading", "Error", "Request error"]);
  // Fixtures come before pinned: every fixture row sits in the fixtures group, and no fixture follows a pinned row.
  const groups = rows.map((r) => r.group);
  expect(groups.every((g) => g === "fixtures" || g === "pinned")).toBe(true);
  expect(groups.lastIndexOf("fixtures")).toBeLessThan(groups.includes("pinned") ? groups.indexOf("pinned") : Infinity);
  expect(rows.filter((r) => r.on).map((r) => r.id)).toEqual([""]);
  // The count on the chip is the number of rows.
  expect(rows.length).toBe(5);
  if (process.env.INSPA_SHOTS)
    await page.screenshot({
      path: join(process.env.INSPA_SHOTS, "state-menu.png"),
    });
  // Esc closes the menu and gives the keyboard back to the chip.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-frame-state-menu")).toHaveCount(0);
  await expect(c).toBeFocused();
});

test("the menu shows the daemon's pictures: Data, Empty and Error within 3 s, then Loading and Request error (FR-3, #1450, #1456, #1955)", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  const c = chip(page, "s2");
  await showChips(page, "s2");
  await c.click();
  const menu = page.getByTestId("editor-frame-state-menu");
  await expect(menu).toBeVisible();
  const opened = Date.now();
  const pic = (id: string) => menu.locator(`[data-item="${id}"] img.v-tn`);
  const thumbUrl = (id: string) => new RegExp(`^/api/frames/s2/states/${id}/thumb\\.png\\?v=`);
  // A real 264 × 180 PNG (2× of the 132 × 90 box), loaded.
  const loaded = (id: string) =>
    expect
      .poll(() => pic(id).evaluate((el) => [(el as HTMLImageElement).naturalWidth, (el as HTMLImageElement).naturalHeight]), { timeout: 3_000 })
      .toEqual([264, 180]);
  await expect(pic("")).toHaveAttribute("src", thumbUrl("live"), { timeout: 3_000 });
  await loaded("");
  console.log(`state thumbnail: Data pictured ${Date.now() - opened} ms after the menu opened`);
  // Ledgerly's declared states (its `?state=` values), each under its own row id (engine #1873).
  for (const id of ["empty", "error"]) {
    await expect(pic(id)).toHaveAttribute("src", thumbUrl(id), { timeout: Math.max(1, 3_000 - (Date.now() - opened)) });
    await loaded(id);
  }
  console.log(`state thumbnail: Empty and Error pictured ${Date.now() - opened} ms after the menu opened`);
  // The held request states: the daemon renders them after the declared ones; until then the row keeps the loading fill.
  for (const id of ["loading", "request-error"]) {
    const row = menu.locator(`[data-item="${id}"]`);
    await expect(row.locator(".v-tn")).toHaveCount(1);
    await expect(pic(id)).toHaveAttribute("src", thumbUrl(id), { timeout: 45_000 });
    await loaded(id);
    await expect(row.locator(".v-tn--loading")).toHaveCount(0);
  }
  console.log(`state thumbnail: Loading and Request error pictured ${Date.now() - opened} ms after the menu opened`);
  // Each row shows its own picture.
  const srcs = await Promise.all(["", "empty", "error", "loading", "request-error"].map((id) => pic(id).getAttribute("src")));
  expect(new Set(srcs).size).toBe(5);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "state-menu-thumbnail.png") });
});

test("picking Empty changes only that frame, and it is saved", async ({ page }) => {
  await open(page);
  const s1Before = await iframeSrc(page, "s1");
  const s2Before = await iframeSrc(page, "s2");
  expect(s2Before).not.toContain("state=");

  await showChips(page, "s2");
  await chip(page, "s2").click();
  await page.getByTestId("editor-frame-state-menu").locator('[data-item="empty"]').click();
  await expect(page.getByTestId("editor-frame-state-menu")).toHaveCount(0);
  await expect(chip(page, "s2")).toHaveAttribute("data-state", "empty");
  await expect(chip(page, "s2")).toContainText("Empty");
  await expect.poll(() => iframeSrc(page, "s2")).toContain("state=empty");
  // The app inside the frame renders its empty state.
  await expect(frame(page, "s2").frameLocator("iframe").getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
  // The neighbour is unchanged: same src, same state.
  expect(await iframeSrc(page, "s1")).toBe(s1Before);
  await expect(chip(page, "s1")).toHaveAttribute("data-state", "");
  await expect.poll(() => savedScreen("s2").dataState).toBe("empty");
  expect(savedScreen("s1").dataState).toBeUndefined();

  // It survives a reload.
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(chip(page, "s2")).toHaveAttribute("data-state", "empty", {
    timeout: 30_000,
  });
  await expect.poll(() => iframeSrc(page, "s2"), { timeout: 30_000 }).toContain("state=empty");
  await expect(chip(page, "s1")).toHaveAttribute("data-state", "");

  // Back to the live data, so the next test starts where it expects.
  await showChips(page, "s2");
  await chip(page, "s2").click();
  await page.getByTestId("editor-frame-state-menu").locator('[data-item=""]').click();
  await expect(chip(page, "s2")).toHaveAttribute("data-state", "");
  await expect.poll(() => savedScreen("s2").dataState).toBeUndefined();
});

test("→ then ← cycle the selected frame's states; the neighbour stays put", async ({ page }) => {
  await open(page);
  // Select Invoices by its body (any zoom) with nothing else holding the keyboard.
  await frame(page, "s2").locator(".ed-frame").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  const c = chip(page, "s2");
  await expect(c).toHaveAttribute("data-state", "");

  await page.keyboard.press("ArrowRight");
  await expect(c).toHaveAttribute("data-state", "empty");
  await page.keyboard.press("ArrowRight");
  await expect(c).toHaveAttribute("data-state", "loading");
  await page.keyboard.press("ArrowLeft");
  await expect(c).toHaveAttribute("data-state", "empty");
  await page.keyboard.press("ArrowLeft");
  await expect(c).toHaveAttribute("data-state", "");
  // Wraps round: ← from the first state lands on the last.
  await page.keyboard.press("ArrowLeft");
  await expect(c).toHaveAttribute("data-state", "request-error");
  // Saved, so the next save is the one waited for below.
  await expect.poll(() => savedScreen("s2").dataState).toBe("request-error");
  await page.keyboard.press("ArrowRight");
  await expect(c).toHaveAttribute("data-state", "");
  await expect(chip(page, "s1")).toHaveAttribute("data-state", "");
  await expect.poll(() => savedScreen("s2").dataState).toBeUndefined();
});

type SavedPin = {
  id: string;
  name: string;
  recipe: { route: string; state: string | null; steps: Array<{ action: string; target?: { selector: string; text?: string } | null }> };
};
const savedPins = (id: string): SavedPin[] =>
  (
    JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ id: string; pinned?: SavedPin[] }>;
    }
  ).screens.find((s) => s.id === id)?.pinned ?? [];
const pinnedFrame = (page: Page) => page.locator('[data-frame^="s2~pin-"]');
/** Nothing selected (so no inspector covers the canvas), fit everything, then select `f` and zoom to it (⇧2). */
async function zoomTo(page: Page, f: ReturnType<Page["locator"]>) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+!");
  // With Move, a picked page has a checkbox in the place of its chips.
  await page.keyboard.press("e");
  await f.locator(".ed-frame").click();
  await expect(f).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Shift+@");
}

/** Every restore answer a frame's app sends the editor, from before the editor's own scripts run. */
async function listenForRestores(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const w = window as unknown as { __restores: unknown[] };
    w.__restores = [];
    window.addEventListener("message", (e) => {
      const m = e.data as { type?: string } | null;
      if (m?.type === "inspa:state-restored") w.__restores.push(m);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __restores: Array<{ id?: string; ok: boolean; reason?: string; step?: number }> }).__restores);
}

test("⌘⇧S pins the selected frame's current state: a Pinned frame that survives a reload; a broken replay says so, and Re-record fixes the same pin", async ({
  page,
}) => {
  const restores = await listenForRestores(page);
  try {
    await open(page);
    // Ledgerly has no modal, so the state is "Export pressed": a click on the app with the page open alone, which its
    // overlay records as a step. Then ⌘⇧S with the frame selected.
    await frame(page, "s2").locator(".ed-frame").click();
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await page.keyboard.press("v");
    await page.keyboard.press("f");
    await frame(page, "s2").frameLocator("iframe").getByRole("button", { name: "Export" }).click();
    // The click left the keyboard inside the app: its overlay forwards ⌘⇧S to the editor, which pins that frame.
    await page.keyboard.press("ControlOrMeta+Shift+S");
    const dialog = page.getByTestId("editor-pin-dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await expect(name).toBeVisible({ timeout: 10_000 });
    await expect(name).toHaveValue(/^Invoices · /);
    await name.fill("Export pressed");
    await name.press("Enter");
    await expect(dialog).toBeHidden();

    // A Pinned frame beside Invoices, with the orange chip and its parent screen's name in the header.
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 10_000 });
    const header = pinnedFrame(page).getByTestId("editor-frame-header");
    await expect(header.getByTestId("editor-frame-pinned")).toHaveText("Pinned");
    await expect(header).toContainText("Export pressed");
    await expect(header).toContainText("Invoices");
    // Saved, with the click as its step; only Invoices got a pin.
    await expect.poll(() => savedPins("s2").length).toBe(1);
    const [pin] = savedPins("s2");
    expect(pin!.recipe.route).toBe("/invoices");
    expect(pin!.recipe.steps.map((s) => s.action)).toEqual(["click"]);
    expect(savedPins("s1")).toEqual([]);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "pinned-frame.png") });

    // It survives a reload, and its app replays the click.
    await page.reload();
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(pinnedFrame(page).getByTestId("editor-frame-pinned")).toBeVisible();
    await zoomTo(page, pinnedFrame(page));
    await expect(pinnedFrame(page).getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
    await expect.poll(restores, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ ok: true }));
    await expect(pinnedFrame(page).getByTestId("editor-frame-unreachable")).toHaveCount(0);

    // The screen changes under the pin: its step's button is gone. The frame says it couldn't reach the state.
    const file = join(app, ".inspa", "workspace.json");
    const doc = JSON.parse(readFileSync(file, "utf8")) as { screens: Array<{ id: string; pinned?: SavedPin[] }> };
    const step = doc.screens.find((s) => s.id === "s2")!.pinned![0]!.recipe.steps[0]!;
    step.target = { ...step.target!, selector: "#gone-from-this-screen", text: "Gone" };
    writeFileSync(file, JSON.stringify(doc, null, 2));
    await page.reload();
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 30_000 });
    await zoomTo(page, pinnedFrame(page));
    await expect.poll(restores, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ ok: false, reason: "unreachable", step: 0 }));
    const lost = pinnedFrame(page).getByTestId("editor-frame-unreachable");
    await expect(lost).toBeVisible();
    await expect(lost).toContainText("Couldn't reach this state");
    await expect(lost.getByRole("button", { name: "Re-record" })).toBeVisible();
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "pinned-unreachable.png") });

    // Re-record: the card goes, the pinned frame is open alone, and the toast says what to do next.
    const before = savedPins("s2")[0]!;
    await lost.getByRole("button", { name: "Re-record" }).click();
    await expect(lost).toHaveCount(0);
    await expect(pinnedFrame(page)).toHaveAttribute("data-selected", "");
    await expect(pinnedFrame(page)).toHaveAttribute("data-focused", "");
    await expect(page.getByText(/^Open the state in this frame, then press .+ to record it again$/)).toBeVisible();
    // The designer opens the state again in that frame (Export, as before) and presses ⌘⇧S: no name dialog, the same pin
    // gets the new recipe, and no pin is added.
    await pinnedFrame(page).frameLocator("iframe").getByRole("button", { name: "Export" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+S");
    await expect(page.getByText(/^Re-recorded /)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("editor-pin-dialog")).toHaveCount(0);
    await expect(page.getByText(/^Open the state in this frame, then press .+ to record it again$/)).toHaveCount(0);
    await expect.poll(() => savedPins("s2")[0]?.recipe.steps[0]?.target?.selector, { timeout: 10_000 }).not.toBe("#gone-from-this-screen");
    const after = savedPins("s2");
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, name: before.name });
    expect(after[0]!.recipe.steps.map((s) => s.action)).toEqual(["click"]);
    await expect(pinnedFrame(page)).toHaveCount(1);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "pinned-rerecorded.png") });

    // After a reload the pin replays again, and the frame no longer says it couldn't reach the state.
    await page.reload();
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 30_000 });
    await zoomTo(page, pinnedFrame(page));
    await expect.poll(restores, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ ok: true }));
    await expect(pinnedFrame(page).getByTestId("editor-frame-unreachable")).toHaveCount(0);
    if (process.env.INSPA_SHOTS) {
      // The pinned header at fit zoom (⇧1): its name and its screen's name both still read.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+!");
      // With Move, a picked page has a checkbox in the place of its chips.
      await page.keyboard.press("e");
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(process.env.INSPA_SHOTS, "pinned-fit.png") });
    }
  } finally {
    // Leave the layout as the other tests expect it: two frames, no pins.
    seedWorkspace(app, WORKSPACE);
  }
});

test("a pin is listed under Pinned in its screen's state menu; picking it restores it in that frame only", async ({ page }) => {
  const restores = await listenForRestores(page);
  try {
    await open(page);
    // Pin "Export pressed" on Invoices, as above: an Interact click in the app, then ⌘⇧S.
    await frame(page, "s2").locator(".ed-frame").click();
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await page.keyboard.press("v");
    await page.keyboard.press("f");
    await frame(page, "s2").frameLocator("iframe").getByRole("button", { name: "Export" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+S");
    const name = page.getByTestId("editor-pin-dialog").getByRole("textbox", { name: "Name" });
    await expect(name).toBeVisible({ timeout: 10_000 });
    await name.fill("Export pressed");
    await name.press("Enter");
    await expect.poll(() => savedPins("s2").length).toBe(1);
    const pinId = savedPins("s2")[0]!.id;

    // After a reload (the pin comes from the saved layout), Invoices' chip counts it and its menu lists it last, under Pinned.
    await page.reload();
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 30_000 });
    // Zoomed to Invoices so its app is live and declares its fixtures (inspa:ready).
    await zoomTo(page, frame(page, "s2"));
    const c = chip(page, "s2");
    await expect(c.locator(".c")).toHaveText("· 1 of 6", { timeout: 30_000 });
    await showChips(page, "s2");
    await c.click();
    const rows = await menuRows(page);
    expect(rows.map((r) => [r.id, r.group])).toEqual([
      ["", "fixtures"],
      ["empty", "fixtures"],
      ["loading", "fixtures"],
      ["error", "fixtures"],
      ["request-error", "fixtures"],
      [pinId, "pinned"],
    ]);
    expect(rows.at(-1)!.text).toBe("Export pressed");
    expect(rows.filter((r) => r.on).map((r) => r.id)).toEqual([""]);
    // Its picture is the daemon's (#1456): the loading fill until the pin is pictured, then that picture. Never another's.
    const pinRow = page.getByTestId("editor-frame-state-menu").locator(`[data-item="${pinId}"]`);
    await expect(pinRow.locator(".v-tn")).toHaveCount(1);
    const pinPic = await pinRow
      .locator("img.v-tn")
      .getAttribute("src", { timeout: 100 })
      .catch(() => null);
    if (pinPic) expect(pinPic).toMatch(new RegExp(`^/api/frames/s2/states/${pinId}/thumb\\.png\\?v=`));
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "state-menu-pinned.png") });

    // Picking it restores the pin in Invoices' own frame: the chip names it, the app replays the click, nothing is saved.
    const s1Before = await iframeSrc(page, "s1");
    await pinRow.click();
    await expect(page.getByTestId("editor-frame-state-menu")).toHaveCount(0);
    await expect(c).toHaveAttribute("data-state", pinId);
    await expect(c).toContainText("Export pressed");
    await expect.poll(restores, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ id: "restore-s2", ok: true }));
    // Still Invoices: no Pinned chip on the screen itself, and the neighbour is untouched.
    await expect(frame(page, "s2").getByTestId("editor-frame-header").getByTestId("editor-frame-pinned")).toHaveCount(0);
    expect(await iframeSrc(page, "s1")).toBe(s1Before);
    await expect(chip(page, "s1")).toHaveAttribute("data-state", "");
    expect(savedScreen("s2").dataState).toBeUndefined();
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "state-picked-pin.png") });

    // Picking a fixture again leaves the pin: Empty loads in that frame and is saved, as before.
    await showChips(page, "s2");
    await c.click();
    await page.getByTestId("editor-frame-state-menu").locator('[data-item="empty"]').click();
    await expect(c).toHaveAttribute("data-state", "empty");
    await expect.poll(() => iframeSrc(page, "s2")).toContain("state=empty");
    await expect(frame(page, "s2").frameLocator("iframe").getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => savedScreen("s2").dataState).toBe("empty");

    // ⌥-picking the pin asks for no new frame: it already is one, and it never lands in the screen's saved states.
    await showChips(page, "s2");
    await c.click();
    await page
      .getByTestId("editor-frame-state-menu")
      .locator(`[data-item="${pinId}"]`)
      .click({ modifiers: ["Alt"] });
    await page.waitForTimeout(500);
    expect(savedScreen("s2").states ?? []).not.toContain(pinId);
    await expect(page.locator('[data-frame^="s2~state-pin"]')).toHaveCount(0);

    // Spread (⇧S) fans out the fixture states only: no spread frame for the pin; ⇧S again collapses.
    await page.keyboard.press("Escape");
    await frame(page, "s2").getByTestId("editor-frame-header").locator("b").click();
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await page.keyboard.press("Shift+S");
    const spread = page.locator('[data-frame^="s2~state-"]');
    await expect.poll(() => spread.count(), { timeout: 15_000 }).toBeGreaterThan(1);
    await expect(page.locator('[data-frame^="s2~state-pin"]')).toHaveCount(0);
    await page.keyboard.press("Shift+S");
    await expect(spread).toHaveCount(0, { timeout: 15_000 });
  } finally {
    seedWorkspace(app, WORKSPACE);
  }
});

test("the daemon lists Ledgerly's declared and held states under the editor's row ids, each with its own 264 × 180 picture (FR-3, #1873)", async () => {
  test.setTimeout(90_000);
  type Report = { states: { id: string; thumbnail?: string; source: { from: string } }[] };
  const ask = async (): Promise<Report> => (await fetch(new URL("/api/frames/states?frameId=s2", baseUrl))).json() as Promise<Report>;
  const pictured = (r: Report, id: string) => r.states.find((s) => s.id === id)?.thumbnail;
  const asked = Date.now();
  let report = await ask();
  // Empty and Error, the app's own `?state=` values, are pictured within 5 s of the first ask.
  await expect
    .poll(
      async () => {
        report = await ask();
        return ["empty", "error"].filter((id) => pictured(report, id));
      },
      { timeout: 5_000, intervals: [100] },
    )
    .toEqual(["empty", "error"]);
  console.log(`declared states pictured ${Date.now() - asked} ms after the first ask`);
  // Loading and Request error (held requests) are listed and pictured too.
  await expect
    .poll(
      async () => {
        report = await ask();
        return ["loading", "request-error"].filter((id) => pictured(report, id));
      },
      { timeout: 30_000 },
    )
    .toEqual(["loading", "request-error"]);
  expect(report.states.map((s) => [s.id, s.source.from])).toEqual(
    expect.arrayContaining([
      ["live", "live"],
      ["empty", "declared"],
      ["error", "declared"],
      ["loading", "held"],
      ["request-error", "held"],
    ]),
  );
  await expect.poll(async () => pictured((report = await ask()), "live"), { timeout: 30_000 }).toBeTruthy();
  const pngs = new Map<string, Buffer>();
  for (const id of ["live", "empty", "error", "loading", "request-error"]) {
    const res = await fetch(new URL(pictured(report, id)!, baseUrl));
    expect(res.status).toBe(200);
    const png = Buffer.from(await res.arrayBuffer());
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([264, 180]);
    pngs.set(id, png);
    if (process.env.INSPA_SHOTS) writeFileSync(join(process.env.INSPA_SHOTS, `state-thumb-${id}.png`), png);
  }
  // Each is that state's screen, not Data's. (Ledgerly answers a failed request with its own error screen, so Request
  // error may look like Error; the others all differ.)
  for (const id of ["empty", "error", "loading", "request-error"]) expect(pngs.get(id)!.equals(pngs.get("live")!)).toBe(false);
  const own = ["empty", "error", "loading"].map((id) => pngs.get(id)!);
  for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) expect(own[i]!.equals(own[j]!)).toBe(false);
});

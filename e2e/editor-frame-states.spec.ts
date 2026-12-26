// Playwright project `editor-frame-states` (derived from this file, see e2e/projects.mjs): the open page's state menu
// (#560 FR-3; master doc › E04 Frames, anatomy callout 2) on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. there is a state menu only on a page open alone;
//   2. it lists the states the page has, fixtures first, with the current one marked;
//   3. picking Empty changes only that frame (its neighbour is unchanged), and it survives a reload;
//   4. → then ← cycle the open page's states;
//   5. ⌘⇧S pins the selected frame's state (FR-10): a Pinned frame that survives a reload, and a replay that breaks
//      says "Couldn't reach this state" with Re-record, which records the same pin again (no new pin);
//   6. the pin is listed in the page's state menu, after the fixtures; picking it restores it in that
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
/** The state menu's button, in the bar over a page that is open alone. */
const state = (page: Page) => page.getByTestId("open-page-state");
const stateMenu = (page: Page) => page.getByTestId("open-page-state-menu");
/** Opens Invoices alone and waits until its states are known. */
async function openAlone(page: Page, id = "s2") {
  await frame(page, id).locator(".ed-frame").click();
  await expect(frame(page, id)).toHaveAttribute("data-selected", "");
  await page.keyboard.press("f");
  await expect(frame(page, id)).toHaveAttribute("data-focused", "");
  await expect(state(page)).toBeVisible({ timeout: 30_000 });
}
const allPages = async (page: Page) => {
  await page.getByTestId("open-page-back").click();
  await expect(page.getByTestId("open-page-bar")).toHaveCount(0);
};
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
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
}

/** The menu's rows, in order. */
async function menuRows(page: Page) {
  await expect(stateMenu(page)).toBeVisible();
  return stateMenu(page)
    .locator('[role="menuitemradio"]')
    .evaluateAll((els) => els.map((el) => ({ id: el.getAttribute("data-item"), on: el.getAttribute("aria-checked") === "true", text: el.textContent })));
}

test("states are only on the open page: each one it has, by name and once, with the one showing marked", async ({ page }) => {
  await open(page);
  await frame(page, "s2").locator(".ed-frame").click();
  await expect(state(page)).toHaveCount(0);
  await openAlone(page);
  await expect(state(page)).toHaveText("Normal");
  await state(page).click();
  // Ledgerly declares empty and error; its Error stands for a failed request too.
  expect(await menuRows(page)).toEqual([
    { id: "", on: true, text: "Normal" },
    { id: "empty", on: false, text: "Empty" },
    { id: "loading", on: false, text: "Loading" },
    { id: "error", on: false, text: "Error" },
  ]);
  // Esc closes the menu, gives the keyboard back to its button, and the page stays open.
  await page.keyboard.press("Escape");
  await expect(stateMenu(page)).toHaveCount(0);
  await expect(state(page)).toBeFocused();
  await expect(page.getByTestId("open-page-bar")).toBeVisible();
});

test("the menu shows the daemon's pictures: Data, Empty and Error within 3 s, then Loading (FR-3, #1450, #1456, #1955)", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await openAlone(page);
  await state(page).click();
  const menu = stateMenu(page);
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
  // The held request: the daemon renders it after the declared ones; until then the row keeps the loading fill.
  for (const id of ["loading"]) {
    const row = menu.locator(`[data-item="${id}"]`);
    await expect(row.locator(".v-tn")).toHaveCount(1);
    await expect(pic(id)).toHaveAttribute("src", thumbUrl(id), { timeout: 45_000 });
    await loaded(id);
    await expect(row.locator(".v-tn--loading")).toHaveCount(0);
  }
  console.log(`state thumbnail: Loading pictured ${Date.now() - opened} ms after the menu opened`);
  // Each row shows its own picture.
  const srcs = await Promise.all(["", "empty", "error", "loading"].map((id) => pic(id).getAttribute("src")));
  expect(new Set(srcs).size).toBe(4);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "state-menu-thumbnail.png") });
});

test("picking Empty changes only that page, and it is saved", async ({ page }) => {
  await open(page);
  const s1Before = await iframeSrc(page, "s1");
  await openAlone(page);
  expect(await iframeSrc(page, "s2")).not.toContain("state=");
  await state(page).click();
  await stateMenu(page).locator('[data-item="empty"]').click();
  await expect(stateMenu(page)).toHaveCount(0);
  await expect(state(page)).toHaveText("Empty");
  await expect.poll(() => iframeSrc(page, "s2")).toContain("state=empty");
  await expect(frame(page, "s2").frameLocator("iframe").getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => savedScreen("s2").dataState).toBe("empty");
  expect(savedScreen("s1").dataState).toBeUndefined();
  await allPages(page);
  await expect.poll(() => iframeSrc(page, "s1")).toBe(s1Before);

  // It survives a reload.
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await openAlone(page);
  await expect(state(page)).toHaveAttribute("data-value", "empty", { timeout: 30_000 });
  await expect.poll(() => iframeSrc(page, "s2"), { timeout: 30_000 }).toContain("state=empty");

  // Back to the live data, so the next test starts where it expects.
  await state(page).click();
  await stateMenu(page).locator('[data-item=""]').click();
  await expect(state(page)).toHaveAttribute("data-value", "");
  await expect.poll(() => savedScreen("s2").dataState).toBeUndefined();
});

test("→ and ← cycle the open page's states, and do nothing on the canvas", async ({ page }) => {
  await open(page);
  await frame(page, "s2").locator(".ed-frame").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await page.keyboard.press("ArrowRight");
  await openAlone(page);
  const at = (id: string) => expect(state(page)).toHaveAttribute("data-value", id);
  await at("");
  for (const id of ["empty", "loading"]) {
    await page.keyboard.press("ArrowRight");
    await at(id);
  }
  for (const id of ["empty", "", "error"]) {
    await page.keyboard.press("ArrowLeft");
    await at(id);
  }
  await expect.poll(() => savedScreen("s2").dataState).toBe("error");
  await page.keyboard.press("ArrowRight");
  await at("");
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

test("a pin is listed last in its page's state menu; picking it restores it in that frame only", async ({ page }) => {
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

    // After a reload (the pin comes from the saved layout) Invoices' menu lists it last.
    await page.reload();
    await expect(pinnedFrame(page)).toHaveCount(1, { timeout: 30_000 });
    const s1Before = await iframeSrc(page, "s1");
    await openAlone(page);
    await state(page).click();
    const rows = await menuRows(page);
    expect(rows.map((r) => r.id)).toEqual(["", "empty", "loading", "error", pinId]);
    expect(rows.at(-1)!.text).toBe("Export pressed");
    expect(rows.filter((r) => r.on).map((r) => r.id)).toEqual([""]);
    // Its picture is the daemon's (#1456): the loading fill until the pin is pictured. Never another's.
    const pinRow = stateMenu(page).locator(`[data-item="${pinId}"]`);
    await expect(pinRow.locator(".v-tn")).toHaveCount(1);

    // Picking it restores the pin in Invoices' own frame: the app replays the click, nothing is saved.
    await pinRow.click();
    await expect(state(page)).toHaveAttribute("data-value", pinId);
    await expect(state(page)).toHaveText("Export pressed");
    await expect.poll(restores, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ id: "restore-s2", ok: true }));
    expect(savedScreen("s2").dataState).toBeUndefined();

    // Picking a fixture again leaves the pin: Empty loads in that frame and is saved, as before.
    await state(page).click();
    await stateMenu(page).locator('[data-item="empty"]').click();
    await expect.poll(() => iframeSrc(page, "s2")).toContain("state=empty");
    await expect(frame(page, "s2").frameLocator("iframe").getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => savedScreen("s2").dataState).toBe("empty");
    await allPages(page);
    await expect.poll(() => iframeSrc(page, "s1")).toBe(s1Before);

    // Spread (⇧S) fans out the fixture states only: no spread frame for the pin; ⇧S again collapses.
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

// Playwright project `editor-surfaces`: the transient surfaces of the editor (#585, master doc › E12 Surfaces) on the
// demo:
//   1. SF-5 tooltips: name and key after a 500 ms rest, below a top-island control; the next one along the toolbar
//      shows at once; a key or a press hides it; Esc still closes the open popover, not just the tooltip.
//   2. SF-8 drop: files dragged over the window say where they land (the canvas, a named frame) and what the drop
//      does, with no git words; leaving the window takes the overlay away; a dropped folder opens as a project
//      (`openFolder`, which this host sends to the launcher).
//   3. SF-3 rail-row menus: a Screens row opens its own menu (right-click or ⇧F10) with the row's verbs and keys.
//   4. SF-9 system notifications: a run that lands while inspa is in the background shows one notification, with no
//      git words, and clicking it opens History and changes on that turn.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-surfaces-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
}

const GIT_WORDS = /\b(commit|branch|PR|pull|push|main|merge)\b/i;

test("SF-5: a tooltip waits 500 ms, names the control and its key, then the next one along the toolbar is instant", async ({ page }) => {
  await open(page);
  const tip = page.getByTestId("editor-tooltip");
  const steps = page.getByTestId("editor-steps");
  const mark = page.getByTestId("editor-mark");
  // No native title alongside it: one tooltip, not two.
  await expect(steps).not.toHaveAttribute("title");

  // Timed in the page: from the pointer arriving on the control to the tooltip appearing.
  await page.evaluate(() => {
    const w = window as unknown as { __over?: number; __shown?: number };
    document.querySelector('[data-testid="editor-steps"]')?.addEventListener("pointerover", () => (w.__over ??= performance.now()));
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="editor-tooltip"]')) w.__shown ??= performance.now();
    }).observe(document.body, { childList: true, subtree: true });
  });
  const s = await box(steps);
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await expect(tip).toBeVisible({ timeout: 1_500 });
  const waited = await page.evaluate(() => {
    const w = window as unknown as { __over?: number; __shown?: number };
    return (w.__shown ?? 0) - (w.__over ?? 0);
  });
  expect(waited).toBeGreaterThanOrEqual(490);
  await expect(tip).toHaveText("History⇧H");
  await expect(tip.locator("kbd")).toHaveText("⇧H");
  // Below the island, 8 px off, so it is not where the pointer came from.
  const t = await box(tip);
  expect(t.y).toBeGreaterThanOrEqual(s.y + s.height + 6);
  expect(t.y).toBeLessThanOrEqual(s.y + s.height + 10);

  // Along the toolbar: the next control's tooltip shows at once, with no fade.
  const m = await box(mark);
  await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2, { steps: 4 });
  await expect(tip).toHaveText("inspa menu", { timeout: 150 });
  await expect(tip).toHaveAttribute("data-instant", "");

  // A key hides it, and the next rest waits again.
  await page.keyboard.press("Shift");
  await expect(tip).toHaveCount(0);

  // Off any control: nothing.
  await page.mouse.move(720, 450);
  await page.waitForTimeout(700);
  await expect(tip).toHaveCount(0);

  // The rail uses them too: name and key, to the right of the vertical rail, and no native title.
  const rail = page.getByTestId("rail-screens");
  await expect(rail).not.toHaveAttribute("title");
  const r = await box(rail);
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await expect(tip).toBeVisible({ timeout: 1_500 });
  await expect(tip.locator("kbd")).toHaveText(/^⌘\d$/);
  const rt = await box(tip);
  expect(rt.x).toBeGreaterThanOrEqual(r.x + r.width + 6);
});

test("SF-5: a press hides the tooltip and Esc still closes the popover it opened, focus back on its button", async ({ page }) => {
  await open(page);
  const steps = page.getByTestId("editor-steps");
  await steps.hover();
  await expect(page.getByTestId("editor-tooltip")).toBeVisible({ timeout: 1_500 });
  await steps.click();
  await expect(page.getByTestId("editor-tooltip")).toHaveCount(0);
  const pop = page.getByRole("dialog").first();
  await expect(pop).toBeVisible();
  // Moving inside the open control brings no tooltip back over what it opened.
  const s = await box(steps);
  await page.mouse.move(s.x + 4, s.y + s.height / 2, { steps: 3 });
  await page.mouse.move(s.x + s.width - 4, s.y + s.height / 2, { steps: 3 });
  await page.waitForTimeout(700);
  expect(await page.getByTestId("editor-tooltip").count()).toBe(0);
  await page.keyboard.press("Escape");
  await expect(pop).toBeHidden();
  await expect(steps).toBeFocused();
});

test("SF-2: an island popover sits 8 px from its opener, one at a time; Esc gives focus back, a press outside closes it", async ({ page }) => {
  await open(page);
  const project = page.getByTestId("editor-project");
  await project.focus();
  await page.keyboard.press("Enter");
  const pop = page.getByTestId("editor-project-pop");
  await expect(pop).toBeVisible();
  const a = await box(project);
  const p = await box(pop);
  expect(Math.round(p.y - (a.y + a.height))).toBe(8);
  expect(Math.round(p.x)).toBe(Math.round(a.x));
  expect(await pop.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("12px");
  // Opening another popover replaces it: one at a time.
  await page.getByTestId("editor-app-state").click();
  await expect(pop).toHaveCount(0);
  await expect(page.getByTestId("editor-status-pop")).toBeVisible();
  // Esc closes it and gives focus back to its opener.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-status-pop")).toHaveCount(0);
  await expect(page.getByTestId("editor-app-state")).toBeFocused();
  // Share lines up with its opener's right edge; a press on the canvas closes it.
  const share = page.getByTestId("editor-share");
  await share.click();
  const sp = page.getByTestId("editor-share-pop");
  await expect(sp).toBeVisible();
  const s = await box(share);
  const q = await box(sp);
  expect(Math.round(q.x + q.width)).toBe(Math.round(s.x + s.width));
  expect(Math.round(q.y - (s.y + s.height))).toBe(8);
  const vp = page.viewportSize()!;
  await page.mouse.click(vp.width / 2, vp.height - 200);
  await expect(sp).toHaveCount(0);
});

test("SF-2: a popover wears sh-3 and closes when its anchor scrolls away", async ({ page }) => {
  await open(page);
  const project = page.getByTestId("editor-project");
  await project.click();
  const pop = page.getByTestId("editor-project-pop");
  await expect(pop).toBeVisible();
  // sh-3: the kit's shadow token, the same value the popover's box-shadow computes to.
  const shadow = await pop.evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.boxShadow = "var(--sh-3)";
    el.parentElement!.appendChild(probe);
    const want = getComputedStyle(probe).boxShadow;
    probe.remove();
    return { got: getComputedStyle(el).boxShadow, want };
  });
  expect(shadow.want).not.toBe("none");
  expect(shadow.got).toBe(shadow.want);
  // Its anchor scrolled out of the window (here: no longer drawn), then a scroll: the popover goes with it.
  await project.evaluate((el) => {
    (el as HTMLElement).style.display = "none";
    document.dispatchEvent(new Event("scroll"));
  });
  await expect(pop).toHaveCount(0);
});

/**
 * Fires a drag event at the element under (x, y), carrying a file: a PDF brief, or the PNG whose base64 bytes are
 * `png` (an image the canvas keeps as an image note); a folder entry instead when `folder` is set.
 */
async function drag(page: Page, type: "dragenter" | "dragover" | "dragleave" | "drop", x: number, y: number, folder?: string, png?: string) {
  await page.evaluate(
    ({ type, x, y, folder, png }) => {
      const target = document.elementFromPoint(x, y) ?? document.body;
      const dt = new DataTransfer();
      if (png) dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "moodboard.png", { type: "image/png" }));
      else dt.items.add(new File(["x"], "brief.pdf", { type: "application/pdf" }));
      const e = new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt });
      if (folder) {
        // A folder's entry, as a desktop drop carries it (DataTransfer can't be given one from a page).
        const items = [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: folder }), getAsFile: () => null }];
        Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], items, files: [] } });
      }
      target.dispatchEvent(e);
    },
    { type, x, y, folder, png },
  );
}

/**
 * A 100×200 PNG (blue), built at run time, in base64: real bytes, so the image store takes it and the browser reads
 * its size.
 */
function tinyPng(): string {
  const w = 100;
  const h = 200;
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([36, 72, 216]))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", pixels),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/** A point on the empty canvas: on the editor, off every frame, island, panel and button. */
async function emptyPoint(page: Page) {
  const at = await page.evaluate(() => {
    for (let y = 120; y < innerHeight - 120; y += 40) {
      for (let x = innerWidth - 120; x > 300; x -= 40) {
        const el = document.elementFromPoint(x, y);
        if (!el?.closest('[data-testid="editor"]')) continue;
        if (el.closest("[data-frame], button, [role=group], [role=navigation], aside, [data-testid=composer], input, textarea")) continue;
        return { x, y };
      }
    }
    return null;
  });
  if (!at) throw new Error("no empty canvas to drop on");
  return at;
}

test("SF-8: dragging files says where they land and what happens; leaving takes it away", async ({ page }) => {
  await open(page);
  const overlay = page.getByTestId("editor-drop");

  // Empty canvas, away from the frames and the islands.
  const frame = page.getByTestId("editor-frame").first();
  const f = await box(frame);
  const empty = await emptyPoint(page);
  await drag(page, "dragenter", empty.x, empty.y);
  await expect(overlay).toBeVisible();
  const canvasWords = await overlay.innerText();
  await expect(page.getByTestId("editor-drop-does")).toContainText("a folder opens as a project");
  expect(canvasWords).not.toMatch(GIT_WORDS);

  // Over a frame: its name, as a reference.
  await drag(page, "dragover", f.x + f.width / 2, f.y + f.height / 2);
  await expect(overlay).toHaveAttribute("data-target", "element");
  await expect(page.getByTestId("editor-drop-where")).toHaveText(/^Drop on \S/);
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach as a reference");
  expect(await overlay.innerText()).not.toMatch(GIT_WORDS);
  // It takes no input: the frame under it is still what the pointer is on.
  await expect(overlay).toHaveCSS("pointer-events", "none");
  // The box sits over that frame, or the element under the pointer in it (clipped to the window), not in the middle of
  // the window.
  const b = await box(page.getByTestId("editor-drop-box"));
  expect(b.x).toBeGreaterThanOrEqual(Math.max(0, f.x) - 2);
  expect(b.y).toBeGreaterThanOrEqual(Math.max(0, f.y) - 2);
  expect(b.x + b.width).toBeLessThanOrEqual(f.x + f.width + 2);
  expect(b.y + b.height).toBeLessThanOrEqual(f.y + f.height + 2);

  await drag(page, "dragleave", empty.x, empty.y);
  await expect(overlay).toHaveCount(0);
});

test("SF-8: the drag shield: in Interact, frames give up the pointer while files are dragged, and take it back", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const f = await box(frame);
  const iframe = frame.locator("iframe").first();
  await page.keyboard.press("i");
  await expect(page.getByTestId("editor-interact-banner")).toBeVisible();
  // In Interact the app takes the pointer, so a file dragged over it would go to the app, not the editor.
  await expect(iframe).toHaveCSS("pointer-events", "auto");
  await drag(page, "dragenter", f.x + f.width / 2, f.y + f.height / 2);
  await expect(page.getByTestId("editor-drop")).toBeVisible();
  await expect(iframe).toHaveCSS("pointer-events", "none");
  // Leaving the window takes the shield away with the overlay.
  await drag(page, "dragleave", f.x + f.width / 2, f.y + f.height / 2);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await expect(iframe).toHaveCSS("pointer-events", "auto");
  // And a drop does too.
  await drag(page, "dragenter", f.x + f.width / 2, f.y + f.height / 2);
  await expect(iframe).toHaveCSS("pointer-events", "none");
  await drag(page, "drop", f.x + f.width / 2, f.y + f.height / 2);
  await expect(iframe).toHaveCSS("pointer-events", "auto");
});

/**
 * A point on the invoice table inside the frame's page, on screen: an element for sure, wherever earlier tests left the
 * camera (the frame's middle can fall on bare page). The frame's middle when the page has no table.
 */
async function onTable(frame: Locator) {
  const f = await box(frame);
  const table = frame.frameLocator("iframe").first().locator("table").first();
  await expect(table).toBeVisible({ timeout: 20_000 });
  const t = await table.boundingBox();
  if (!t) return { x: f.x + f.width / 2, y: f.y + f.height / 2 };
  const top = Math.max(t.y, f.y);
  const bottom = Math.min(t.y + t.height, f.y + f.height);
  return { x: t.x + t.width / 2, y: top + Math.min(80, (bottom - top) / 2) };
}

test("SF-8: a file dropped on an element attaches as a reference for a prompt about that element", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const { x, y } = await onTable(frame);
  // Dragged over the frame's middle, the overlay names the element there (the board's "Drop on InvoiceTable") and boxes it.
  await drag(page, "dragenter", x, y);
  await drag(page, "dragover", x, y);
  // Hit-tested as hover is: the component instance round the deepest element there, not the frame or "this screen".
  const frameName = (await frame.getAttribute("data-frame-name")) ?? "";
  await expect(page.getByTestId("editor-drop-where")).toHaveText(/^Drop on [A-Z]\w+$/);
  const picked = (await page.getByTestId("editor-drop-where").innerText()).replace(/^Drop on /, "");
  expect(picked).not.toBe(frameName);
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach as a reference");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  const b = await box(page.getByTestId("editor-drop-box"));
  expect(b.x).toBeLessThanOrEqual(x);
  expect(b.x + b.width).toBeGreaterThanOrEqual(x);
  expect(b.y).toBeLessThanOrEqual(y);
  expect(b.y + b.height).toBeGreaterThanOrEqual(y);

  await drag(page, "drop", x, y);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  // A PDF isn't an image the composer attaches (CM-6), so it is saved to the project's context, which every run reads,
  // and the prompt names it: a reference for that element, with no refusal chip (#585 AC6).
  await expect(page.getByTestId("editor-toast").filter({ hasText: /^Added brief(-\d+)?\.pdf to the project's context/ })).toHaveCount(1);
  await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveValue(/Use brief\.pdf from the project's context\./);
  await expect(page.getByTestId("composer-context")).toContainText(/Context · \d+/);
  // The prompt is about that element: it is selected, and the composer's chip names it.
  await expect(page.getByTestId("editor-selchip")).toContainText(picked);
  await expect(page.getByTestId("composer-target")).toContainText(picked);
  // The drag shield went with the overlay.
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-ed-dropping"))).toBe(false);
});

test("SF-8: a file dropped on the canvas attaches to the prompt, as the overlay said", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  await drag(page, "dragenter", at.x, at.y);
  await expect(page.getByTestId("editor-drop-does")).toContainText("to attach to your prompt");
  await drag(page, "drop", at.x, at.y);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  // A PDF goes to the project's context and the prompt names it (CM-6 attaches only PNG, JPEG or WebP).
  await expect(page.getByTestId("editor-toast").filter({ hasText: "to the project's context" })).toHaveCount(1);
  await expect(page.getByTestId("composer-input")).toHaveValue(/from the project's context\./);
  await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
});

test("SF-8: an image dropped on an element still attaches to the prompt itself", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const { x, y } = await onTable(frame);
  const png = tinyPng();
  await drag(page, "dragenter", x, y, undefined, png);
  await drag(page, "dragover", x, y, undefined, png);
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach as a reference");
  await drag(page, "drop", x, y, undefined, png);
  await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
  await expect(page.getByTestId("editor-toast").filter({ hasText: "context" })).toHaveCount(0);
});

/** Fires a drag event at the element under (x, y) carrying a link, as a browser tab's address dragged in does (no files). */
async function dragLink(page: Page, type: "dragenter" | "dragover" | "dragleave" | "drop", x: number, y: number, url: string) {
  await page.evaluate(
    ({ type, x, y, url }) => {
      const target = document.elementFromPoint(x, y) ?? document.body;
      const dt = new DataTransfer();
      dt.setData("text/uri-list", `# dragged from a tab\r\n${url}`);
      dt.setData("text/plain", url);
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    },
    { type, x, y, url },
  );
}

// An address with git words in it: the overlay never shows the link itself, so none reach the screen.
const LINK = "https://example.com/main/pull/42";

test("SF-8: a link dropped on an element goes into the prompt as a reference for that element", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const { x, y } = await onTable(frame);
  await dragLink(page, "dragenter", x, y, LINK);
  await dragLink(page, "dragover", x, y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveAttribute("data-target", "element");
  // A held drag sends dragover again and again (every 50 ms or so): it names the element once the frame answers.
  await expect
    .poll(async () => {
      await dragLink(page, "dragover", x, y, LINK);
      return page.getByTestId("editor-drop-where").innerText();
    })
    .toMatch(/^Drop on [A-Z]\w+$/);
  const picked = (await page.getByTestId("editor-drop-where").innerText()).replace(/^Drop on /, "");
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach as a reference");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  await dragLink(page, "drop", x, y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  // The link is in the prompt (once, not also typed in by the browser), and the prompt is about that element.
  await expect(page.getByTestId("composer-input")).toHaveValue(LINK);
  await expect(page.getByTestId("composer-target")).toContainText(picked);
  await expect(page.getByTestId("editor-toast")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-ed-dropping"))).toBe(false);
});

test("SF-8: a link dropped on the canvas goes into the prompt; a drag that starts inside the editor shows nothing", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop-where")).toHaveText("Drop on the canvas");
  // A link is never a folder or an image note: it says where it goes.
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach the link to your prompt");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  await dragLink(page, "drop", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveValue(LINK);
  await expect(page.getByTestId("editor-toast")).toHaveCount(0);

  // A drag that began in this window (here a link in the chrome) is the editor's own: no overlay.
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() })));
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await dragLink(page, "dragover", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent("dragend", { bubbles: true })));
  // Once it ends, a link from elsewhere shows it again.
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toBeVisible();
  await dragLink(page, "dragleave", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
});

/** Fires a drag event at the element under (x, y) carrying a link, as a browser tab's address dragged in does (no files). */
async function dragLink(page: Page, type: "dragenter" | "dragover" | "dragleave" | "drop", x: number, y: number, url: string) {
  await page.evaluate(
    ({ type, x, y, url }) => {
      const target = document.elementFromPoint(x, y) ?? document.body;
      const dt = new DataTransfer();
      dt.setData("text/uri-list", `# dragged from a tab\r\n${url}`);
      dt.setData("text/plain", url);
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    },
    { type, x, y, url },
  );
}

// An address with git words in it: the overlay never shows the link itself, so none reach the screen.
const LINK = "https://example.com/main/pull/42";

test("SF-8: a link dropped on an element goes into the prompt as a reference for that element", async ({ page }) => {
  await open(page);
  const frame = page.getByTestId("editor-frame").first();
  const { x, y } = await onTable(frame);
  await dragLink(page, "dragenter", x, y, LINK);
  await dragLink(page, "dragover", x, y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveAttribute("data-target", "element");
  // A held drag sends dragover again and again (every 50 ms or so): it names the element once the frame answers.
  await expect
    .poll(async () => {
      await dragLink(page, "dragover", x, y, LINK);
      return page.getByTestId("editor-drop-where").innerText();
    })
    .toMatch(/^Drop on [A-Z]\w+$/);
  const picked = (await page.getByTestId("editor-drop-where").innerText()).replace(/^Drop on /, "");
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach as a reference");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  await dragLink(page, "drop", x, y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  // The link is in the prompt (once, not also typed in by the browser), and the prompt is about that element.
  await expect(page.getByTestId("composer-input")).toHaveValue(LINK);
  await expect(page.getByTestId("composer-target")).toContainText(picked);
  await expect(page.getByTestId("editor-toast")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-ed-dropping"))).toBe(false);
});

test("SF-8: a link dropped on the canvas goes into the prompt; a drag that starts inside the editor shows nothing", async ({ page }) => {
  await open(page);
  const at = await emptyPoint(page);
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop-where")).toHaveText("Drop on the canvas");
  // A link is never a folder or an image note: it says where it goes.
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to attach the link to your prompt");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  await dragLink(page, "drop", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveValue(LINK);
  await expect(page.getByTestId("editor-toast")).toHaveCount(0);

  // A drag that began in this window (here a link in the chrome) is the editor's own: no overlay.
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() })));
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await dragLink(page, "dragover", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent("dragend", { bubbles: true })));
  // Once it ends, a link from elsewhere shows it again.
  await dragLink(page, "dragenter", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toBeVisible();
  await dragLink(page, "dragleave", at.x, at.y, LINK);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
});

test("SF-8: an image dropped on empty canvas becomes an image note where it landed, and stays after a reload", async ({ page }) => {
  await open(page);
  const png = tinyPng();
  const at = await emptyPoint(page);
  await drag(page, "dragenter", at.x, at.y, undefined, png);
  await expect(page.getByTestId("editor-drop-where")).toHaveText("Drop on the canvas");
  await expect(page.getByTestId("editor-drop-does")).toHaveText("to make an image note");
  expect(await page.getByTestId("editor-drop").innerText()).not.toMatch(GIT_WORDS);
  await drag(page, "drop", at.x, at.y, undefined, png);
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);

  // The note draws the stored picture, centred on the drop point; nothing went to the prompt.
  const note = page.locator('[data-testid="editor-note"]:has([data-testid="editor-note-image"])');
  await expect(note).toHaveCount(1);
  const img = note.getByTestId("editor-note-image");
  await expect(img).toHaveAttribute("src", /^\/api\/scratch\/images\/[0-9a-f]{16}\.png$/);
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(100);
  const b = await box(note);
  expect(Math.abs(b.x + b.width / 2 - at.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(b.y + b.height / 2 - at.y)).toBeLessThanOrEqual(2);
  // Its shape is the picture's: twice as tall as it is wide.
  expect(Math.round(b.height / b.width)).toBe(2);
  await expect(page.getByTestId("composer-attachment")).toHaveCount(0);

  // Saved in the layout, outside the repo: a reload draws it again.
  const images = () =>
    (JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as { scratch?: { kind: string }[] }).scratch?.filter((d) => d.kind === "image")
      .length ?? 0;
  // The save follows the upload, so it can land a moment after the note is drawn.
  await expect.poll(images).toBe(1);
  await page.reload();
  await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="editor-note"]:has([data-testid="editor-note-image"])')).toHaveCount(1);

  // Its menu removes it, from the canvas and the layout.
  const again = page.locator('[data-testid="editor-note"]:has([data-testid="editor-note-image"])');
  const c = await box(again);
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2, { button: "right" });
  await page.getByRole("menuitem", { name: /Remove from canvas/ }).click();
  await expect(again).toHaveCount(0);
  await expect.poll(images).toBe(0);
});

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
] as const) {
  test(`SF-4: at ${width} wide, a toast stays bottom left and never over the expanded composer's box`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    // The first-run welcome toast (C01) is the widest one the editor shows.
    await expect(page.getByTestId("editor-toast")).toHaveCount(1);
    // An image dropped on a frame attaches to the prompt; focused, the composer expands and grows upward (#1017).
    const frame = page.getByTestId("editor-frame").first();
    const f = await box(frame);
    const png = tinyPng();
    await drag(page, "dragenter", f.x + f.width / 2, f.y + f.height / 2, undefined, png);
    await drag(page, "drop", f.x + f.width / 2, f.y + f.height / 2, undefined, png);
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    await page.getByTestId("composer").locator("textarea").focus();
    await expect(page.getByTestId("composer")).toHaveAttribute("data-open", "");
    // The pointer rests on the stack, so the toast doesn't expire while it's measured (SF-4: paused on hover).
    const stack = await box(page.getByTestId("editor-toasts"));
    await page.mouse.move(stack.x + 10, stack.y + stack.height - 6);
    // The composer is its box and, while it shows, its suggestions list above it.
    const overlaps = async () => {
      const hits: string[] = [];
      for (const part of await page.locator('[data-testid="composer"], [data-testid="composer-sugg"]').all()) {
        const c = await box(part);
        for (const t of await page.getByTestId("editor-toast").all()) {
          const b = await box(t);
          const apart = b.x + b.width <= c.x || c.x + c.width <= b.x || b.y + b.height <= c.y || c.y + c.height <= b.y;
          if (!apart)
            hits.push(
              `toast ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)} over ${await part.getAttribute("data-testid")} ${Math.round(c.x)},${Math.round(c.y)} ${Math.round(c.width)}x${Math.round(c.height)}`,
            );
        }
      }
      return hits;
    };
    await expect.poll(overlaps).toEqual([]);
    // Typing a second line grows the box further; the stack stays clear of it.
    await page.keyboard.type("make the totals louder");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("and the overdue rows red");
    await expect.poll(overlaps).toEqual([]);
    await expect(page.getByTestId("editor-toast")).toHaveCount(1);
    // Still bottom left: the stack starts 12 px in from the editor's left edge.
    expect(Math.round((await box(page.getByTestId("editor-toasts"))).x)).toBe(12);
    await page.screenshot({ path: test.info().outputPath(`sf4-toast-composer-${width}.png`) });
  });
}

test("SF-8: a dropped folder opens as a project (openFolder: this host goes to the launcher)", async ({ page }) => {
  await open(page);
  let asked = 0;
  await page.route("**/api/launcher", (route) => {
    asked++;
    // Answer with no launcher, so the page stays put to be checked.
    return route.fulfill({ status: 503, json: { error: "no launcher in this test" } });
  });
  const at = await emptyPoint(page);
  await drag(page, "dragenter", at.x, at.y);
  await expect(page.getByTestId("editor-drop")).toBeVisible();
  await drag(page, "drop", at.x, at.y, "invoices");
  await expect(page.getByTestId("editor-drop")).toHaveCount(0);
  await expect.poll(() => asked, { timeout: 5_000 }).toBe(1);
  // Nothing attached to the prompt for a folder.
  await expect(page.getByTestId("editor-toast")).toHaveCount(0);
});

test("SF-3: a Screens row has its own menu with the row's verbs; typing filters, ↵ runs, Esc gives focus back", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 450);
  await page.keyboard.press("ControlOrMeta+1");
  const row = page.getByTestId("screens-row").first();
  await expect(row).toBeVisible();
  const id = await row.getAttribute("data-frame-id");

  await row.click({ button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toHaveAttribute("data-target", "rail-row");
  await expect(menu).toHaveAccessibleName("Screen menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Go to↵", "FocusF", /^(Add to|Remove from) selection⇧ Click$/]);
  expect(await menu.innerText()).not.toMatch(GIT_WORDS);
  await page.keyboard.type("foc");
  await expect(menu.getByRole("menuitem")).toHaveText(["FocusF"]);
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(`[data-frame="${id}"]`)).toHaveAttribute("data-selected", /.*/);

  // Keyboard only: ⇧F10 on the focused row opens it; Esc closes only the menu and focus goes back to the row.
  await row.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(page.getByTestId("screens-list")).toBeVisible();

  // The same key works without the menu: zoomed away, F on the focused row flies back to the same focus as the menu's.
  const zoom = page.getByTestId("editor-zoom-pct");
  await page.waitForTimeout(800);
  const focused = await zoom.innerText();
  const empty = await emptyPoint(page);
  await page.mouse.click(empty.x, empty.y);
  await page.keyboard.press("ControlOrMeta+Minus");
  await page.keyboard.press("ControlOrMeta+Minus");
  await expect(zoom).not.toHaveText(focused);
  await row.focus();
  await page.keyboard.press("f");
  await expect(zoom).toHaveText(focused);
});

test("SF-3: a Layers row has its own menu with the row's verbs; ⇧F10 opens it, ↵ runs, Esc gives focus back", async ({ page }) => {
  await open(page);
  // Screens first, to pick a frame; then Layers shows its tree.
  await page.mouse.click(720, 450);
  await page.keyboard.press("ControlOrMeta+1");
  const screen = page.getByTestId("screens-row").first();
  await screen.click();
  await page.keyboard.press("ControlOrMeta+3");
  const row = page.getByTestId("layers-row").nth(1);
  await expect(row).toBeVisible({ timeout: 15_000 });

  await row.click({ button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toHaveAttribute("data-target", "layers-row");
  await expect(menu).toHaveAccessibleName("Layer menu");
  const labels = await menu.getByRole("menuitem").allInnerTexts();
  expect(labels[0]).toMatch(/^Select\s*↵$/);
  expect(labels.join(" ")).toMatch(/Hide|Show/);
  expect(await menu.innerText()).not.toMatch(GIT_WORDS);
  await page.keyboard.type("sel");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-selected", "true", { timeout: 5_000 });

  await row.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(page.getByTestId("layers-tree")).toBeVisible();
});

test("SF-6: the desktop shell's update-ready word shows the update banner, and takes it away again", async ({ page }) => {
  // What the shell's updater evaluates in the window (hostUpdate.ts); a page loaded after it reads the flag.
  await page.addInitScript(() => {
    (window as { __INSPA_UPDATE_READY__?: boolean }).__INSPA_UPDATE_READY__ = true;
  });
  await open(page);
  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveCount(1);
  await expect(banner).toHaveAttribute("data-kind", "update");
  await expect(banner).toHaveText("An update is ready");
  expect(await banner.innerText()).not.toMatch(GIT_WORDS);
  await page.evaluate(() => {
    (window as { __INSPA_UPDATE_READY__?: boolean }).__INSPA_UPDATE_READY__ = false;
    window.dispatchEvent(new Event("inspa:update-ready"));
  });
  await expect(banner).toHaveCount(0);
});

type Front = { __front?: boolean; __notes: Array<{ title: string; body?: string; tag?: string; click: () => void }> };

test("SF-9: a run that lands while inspa is in the background notifies once; the click returns to that turn", async ({ page }) => {
  test.setTimeout(120_000);
  // A window in the background, and a stand-in for the OS's notifications that records what was shown.
  await page.addInitScript(() => {
    const w = window as unknown as Front;
    w.__notes = [];
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, opts: { body?: string; tag?: string } = {}) {
        w.__notes.push({ title, body: opts.body, tag: opts.tag, click: () => this.onclick?.() });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
    Object.defineProperty(document, "hidden", { get: () => w.__front !== true, configurable: true });
    document.hasFocus = () => w.__front === true;
  });
  await open(page);
  const rel = "src/components/StateMessage.tsx";
  const source = readFileSync(join(app, rel), "utf8");
  const line = source.split(/\r?\n/).findIndex((l) => l.includes('className="state-message__title"')) + 1;
  await page.evaluate(
    ({ src }) =>
      window.dispatchEvent(
        new CustomEvent("inspa:prompt", {
          detail: { prompt: "make the empty title red\n- color: var(--color-danger)", selection: { src, component: "StateMessage", tag: "p" } },
        }),
      ),
    { src: `${rel}:${line}:7` },
  );
  const notes = () => page.evaluate(() => (window as unknown as Front).__notes.map(({ title, body, tag }) => ({ title, body, tag })));
  await expect.poll(async () => (await notes()).length, { timeout: 60_000 }).toBe(1);
  const [note] = await notes();
  expect(note?.title).toMatch(/^make the empty title red.* landed$/);
  expect(note?.body).toBe("See changes");
  expect(`${note?.title} ${note?.body}`).not.toMatch(GIT_WORDS);
  // Once per landing: nothing more arrives.
  await page.waitForTimeout(1500);
  expect(await notes()).toHaveLength(1);

  // The click brings inspa forward on that turn in History and changes.
  await page.evaluate(() => {
    const w = window as unknown as Front;
    w.__front = true;
    w.__notes[0]?.click();
  });
  const sheet = page.getByTestId("history-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-testid="history-entry"][aria-selected="true"]')).toContainText("make the empty title red");
});

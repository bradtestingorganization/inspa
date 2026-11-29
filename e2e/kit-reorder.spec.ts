// Playwright project `kit-reorder` (derived from this file, see e2e/projects.mjs): @inspa/kit/reorder (#298, follow-ups #375 folded into #563) in real Chromium: a mouse drag lifts the row and the drop reorders it; Esc puts it back and the later release does not click the row; ⌥↓ / ⌥↑ move a focused row and announce it; rows keep only the cross-axis pan for touch and pen; an absolutely positioned row stays absolute when lifted; reducedMotion: false animates the neighbours for 180 ms under OS reduced motion, and the OS default makes them jump
//
// Master doc › Polish › POL-Motion › "Drag to reorder": "Lifted item gets sh-2; neighbours make room. 180 ms,
// --ease-out. Neighbours FLIP; the dragged item follows the pointer with no lag." The page is served from packages/kit
// itself through page.route (reorder.js imports ./motion.js), so the module and its CSS run exactly as they ship.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const kit = join(dirname(dirname(fileURLToPath(import.meta.url))), "packages", "kit");
const ORIGIN = "http://kit.test";

/** Four 40 px rows; `?reduced=false` passes reducedMotion: false, `?abs` positions the rows absolutely. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>reorder</title>
<!-- The caller's row class loads before reorder.css with the same specificity as [data-lifted], the case #375 hit. -->
<style>.row-abs { position: absolute; left: 0; right: 0; margin: 0; }</style>
<link rel="stylesheet" href="./tokens.css"><link rel="stylesheet" href="./reorder.css">
<style>
  body { margin: 0; font: 14px sans-serif; }
  #list { list-style: none; margin: 40px; padding: 0; width: 240px; position: relative; }
  #list li { height: 36px; margin-bottom: 4px; background: var(--paper); border: 1px solid var(--line); box-sizing: border-box; padding: 8px; }
  #list.abs { height: 160px; }
</style>
<ul id="list"><li tabindex="0">A</li><li tabindex="0">B</li><li tabindex="0">C</li><li tabindex="0">D</li></ul>
<script>
  // Every animation a row starts, with its duration: a 180 ms slide can finish before the test looks at it.
  window.__anims = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    window.__anims.push({ row: this.textContent, lifted: this.hasAttribute("data-lifted"), ms: options?.duration ?? 0 });
    return animate.call(this, keyframes, options);
  };
</script>
<script type="module">
  import { createReorder } from "./reorder.js";
  const q = new URLSearchParams(location.search);
  const list = document.getElementById("list");
  const order = ["A", "B", "C", "D"];
  const clicks = [];
  // Like a keyed React list: the caller moves the row's own node, so focus and listeners stay with it.
  const draw = () => {
    [...list.children].forEach((li, i) => {
      order[i] = li.textContent;
      if (q.has("abs")) li.style.top = i * 40 + "px";
    });
  };
  if (q.has("abs")) {
    list.classList.add("abs");
    for (const li of list.children) li.classList.add("row-abs");
  }
  draw();
  list.addEventListener("click", (e) => clicks.push(e.target.textContent));
  const move = (from, to) => {
    const rows = [...list.children];
    list.insertBefore(rows[from], to > from ? rows[to].nextSibling : rows[to]);
    draw();
  };
  const opts = { onMove: move };
  if (q.get("reduced") === "false") opts.reducedMotion = false;
  createReorder(list, opts);
  window.__reorder = { order, clicks };
  window.__ready = true;
</script>`;

async function open(page: Page, query = ""): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path === "" || path === "index.html") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (/^[\w-]+\.js$/.test(path)) return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(kit, path), "utf8") });
    if (/^[\w-]+\.css$/.test(path)) return route.fulfill({ contentType: "text/css", body: readFileSync(join(kit, path), "utf8") });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/${query}`);
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true);
}

type State = { order: string[]; clicks: string[] };
const state = (page: Page) => page.evaluate(() => (window as unknown as { __reorder: State }).__reorder);
const row = (page: Page, name: string) => page.locator("#list li", { hasText: new RegExp(`^${name}$`) });
const centre = async (page: Page, name: string) => {
  const b = (await row(page, name).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** How many animations the neighbours (not the lifted row) have started so far, and the longest duration among them. */
const neighbourAnimations = (page: Page) =>
  page.evaluate(() => {
    const anims = (window as unknown as { __anims: { lifted: boolean; ms: number }[] }).__anims.filter((a) => !a.lifted);
    return { count: anims.length, ms: Math.max(0, ...anims.map((a) => Number(a.ms) || 0)) };
  });

test.describe("@inspa/kit/reorder in Chromium (#563)", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("a drag lifts A (sh-2, grabbing), the drop puts it after B, and the release is not a click", async ({ page }) => {
    await open(page);
    const a = await centre(page, "A");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 10, { steps: 2 });
    await page.mouse.move(a.x, a.y + 50, { steps: 5 });
    const lifted = row(page, "A");
    await expect(lifted).toHaveAttribute("data-lifted", "");
    expect(await lifted.evaluate((el) => getComputedStyle(el).cursor)).toBe("grabbing");
    expect(await lifted.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    // B made room: it slides up over POL-Motion's 180 ms.
    expect((await neighbourAnimations(page)).ms).toBe(180);
    await page.mouse.up();
    await expect.poll(async () => (await state(page)).order).toEqual(["B", "A", "C", "D"]);
    expect((await state(page)).clicks).toEqual([]);
    await expect(page.locator("#list li[data-lifted]")).toHaveCount(0);
  });

  test("Esc puts the row back, and releasing over it later sends no click; a plain click after that still clicks", async ({ page }) => {
    await open(page);
    const a = await centre(page, "A");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 50, { steps: 5 });
    await page.keyboard.press("Escape");
    // Hold the button well past one task, then release back over the same row.
    await page.waitForTimeout(150);
    await page.mouse.move(a.x, a.y, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    expect(await state(page)).toEqual({ order: ["A", "B", "C", "D"], clicks: [] });
    await row(page, "A").click();
    expect((await state(page)).clicks).toEqual(["A"]);
  });

  test("⌥↓ moves the focused row down and announces it; ⌥↑ moves it back", async ({ page }) => {
    await open(page);
    await row(page, "B").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(async () => (await state(page)).order).toEqual(["A", "C", "B", "D"]);
    await expect(page.locator("[data-reorder-live]")).toHaveText("Moved to position 3 of 4.");
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(async () => (await state(page)).order).toEqual(["A", "B", "C", "D"]);
  });

  test("rows leave the browser only the cross-axis pan, so touch and pen drags reorder", async ({ page }) => {
    await open(page);
    expect(await page.locator("#list").getAttribute("data-reorder")).toBe("y");
    expect(await row(page, "A").evaluate((el) => getComputedStyle(el).touchAction)).toBe("pan-x");
  });

  test("an absolutely positioned row stays absolute when lifted", async ({ page }) => {
    await open(page, "?abs");
    const a = await centre(page, "A");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 20, { steps: 4 });
    await expect(row(page, "A")).toHaveAttribute("data-lifted", "");
    expect(await row(page, "A").evaluate((el) => getComputedStyle(el).position)).toBe("absolute");
    expect(await row(page, "A").evaluate((el) => getComputedStyle(el).zIndex)).toBe("1");
    await page.mouse.up();
  });
});

test.describe("@inspa/kit/reorder under OS reduced motion (#563)", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  const dragAPastB = async (page: Page) => {
    const a = await centre(page, "A");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 50, { steps: 5 });
    const anims = await neighbourAnimations(page);
    await page.mouse.up();
    return anims;
  };

  test("the default follows the OS: the neighbours jump, no animation", async ({ page }) => {
    await open(page);
    expect(await dragAPastB(page)).toEqual({ count: 0, ms: 0 });
    await expect.poll(async () => (await state(page)).order).toEqual(["B", "A", "C", "D"]);
  });

  test("reducedMotion: false wins over the OS: the neighbours slide for 180 ms", async ({ page }) => {
    await open(page, "?reduced=false");
    expect((await dragAPastB(page)).ms).toBe(180);
    await expect.poll(async () => (await state(page)).order).toEqual(["B", "A", "C", "D"]);
  });
});

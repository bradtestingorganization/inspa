// V3-07 Inspector (master doc › Canvas screens › V3-07 Inspector), the e2e half of its test table: T-INS-05 to T-INS-11,
// T-INS-13 and T-INS-14, on examples/ledgerly with the fake agent. (T-INS-15 is in v3-motion.spec.ts; T-INS-12, the
// run and History tenants of the same sheet, lands with V3-09/V3-10 in P7/P8 of #1089, which build those tenants.)
//
// The board's sample values are its own design system's (StatusPill padding space-2 → space-3, fill danger-soft →
// danger-subtle). The demo's StatusPill is `padding: var(--space-1) var(--space-3)` on `--color-danger-bg`, so these
// tests read the current token and expect the next one on the scale or in the grid, never a hard-coded name.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-inspector-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  hold.release();
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  hold?.release();
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

const FRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  // The first-run welcome toast would cover the composer and leave mid-test: this viewer has been welcomed.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      /* private window */
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(FRAME).locator(".invoice-table .pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** Where `sel` (the nth match) is on the page, through the frame's zoom. */
async function pagePoint(page: Page, sel: string, nth = 0, at: "left" | "right" = "left") {
  const f = await page.locator(FRAME).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator(FRAME)
    .locator(sel)
    .nth(nth)
    .evaluate((el, side) => {
      const b = el.getBoundingClientRect();
      return { x: side === "right" ? b.right - 6 : b.left + 8, y: b.top + b.height / 2 };
    }, at);
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

/** Hovers `sel` until the overlay names it `name`, then clicks it. */
async function select(page: Page, sel: string, name: string, nth = 0, at: "left" | "right" = "left") {
  await expect(async () => {
    const p = await pagePoint(page, sel, nth, at);
    await page.mouse.move(5, 5);
    await page.mouse.move(p.x, p.y);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
}

async function selectPill(page: Page) {
  await select(page, ".invoice-table .pill--overdue", "StatusPill");
  const insp = page.getByTestId("editor-inspector");
  await expect(insp).toHaveAttribute("data-state", "open", { timeout: 15_000 });
  return insp;
}

/** Opens a section if it is folded (V3-07: only Applies to, Props and the last edited section start open). */
async function unfold(page: Page, section: string) {
  const head = page.getByTestId(`editor-design-${section}-head`);
  await expect(head).toBeVisible({ timeout: 15_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`editor-design-${section}`).locator("[data-fold-body]")).toHaveAttribute("data-state", "open");
}

/** StatusPill's source, both files: the engine writes a direct style edit where it can (an inline style on the JSX here). */
function source(): string {
  return ["src/components/StatusPill.tsx", "src/components/StatusPill.css"].map((f) => readFileSync(join(app, f), "utf8")).join("\n");
}

/** The token chip of a field: its name as shown. */
const chip = (field: Locator) => field.locator(".ed-tok");

/** Every piece of text the sheet shows, input values included (a field's value lives in an input). */
async function sheetTexts(insp: Locator): Promise<string[]> {
  return insp.evaluate((root) => {
    const out: string[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.textContent?.trim();
      if (t) out.push(t);
    }
    for (const i of Array.from(root.querySelectorAll("input, textarea"))) {
      const v = (i as HTMLInputElement).value.trim();
      if (v) out.push(v);
    }
    return out;
  });
}

test("T-INS-05: selecting a StatusPill opens the sheet on it, its source line, and no raw variable anywhere", async ({ page }) => {
  await open(page);
  const insp = await selectPill(page);
  await expect(insp).toHaveAttribute("data-tenant", "inspect");
  // The sheet names its motion token (glide; the fade under the suite's default reduced motion, V3-01 M8).
  await expect(insp).toHaveAttribute("data-motion", /^(glide|fade)$/);
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("StatusPill");
  // The file name, not its path (V3-07 Header: "StatusPill.tsx:7 · on Invoices").
  await expect(page.getByTestId("editor-inspector-src")).toHaveText(/^StatusPill\.tsx:\d+ · on Invoices$/);
  // Wait for the styles and props (the skeletons read the component first), then open every section so folded values count too.
  await expect(page.getByTestId("editor-design-colour-head")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("editor-props")).not.toContainText("Reading the props…", { timeout: 15_000 });
  for (const s of ["layout", "spacing", "type", "colour", "border"]) await unfold(page, s);
  const texts = await sheetTexts(insp);
  expect(texts.length).toBeGreaterThan(10);
  const bad = texts.filter((t) => /--[a-z]|var\(|…$/.test(t));
  expect(bad, "no raw variable, no -- name, no truncated value").toEqual([]);
  // Fields say what kind of value they hold, and the fill is a token chip with its resolved value beside it.
  const fill = page.getByTestId("editor-field-fill");
  await expect(fill).toHaveAttribute("data-value-kind", "token");
  await expect(fill).toHaveAttribute("data-token", /^--color-/);
  await expect(chip(fill)).toHaveText(/^color-.*bg$/);
  await expect(fill.locator(".ed-res")).toHaveText(/^#[0-9a-f]{6}$/);
});

test("T-INS-06: Esc on the canvas removes the sheet after its exit; the empty inspector never renders", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as unknown as { __sawEmpty?: boolean };
    w.__sawEmpty = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="editor-inspector-empty"]')) w.__sawEmpty = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  // Nothing selected: no sheet at all.
  await expect(page.getByTestId("editor-inspector")).toHaveCount(0);
  const insp = await selectPill(page);
  await page.mouse.move(5, 450);
  await page.keyboard.press("Escape");
  await expect(insp).toHaveAttribute("data-state", "closing");
  await expect(page.getByTestId("editor-inspector")).toHaveCount(0, { timeout: 2000 });
  expect(await page.evaluate(() => (window as unknown as { __sawEmpty?: boolean }).__sawEmpty)).toBe(false);
  // The close button does the same.
  await selectPill(page);
  await page.getByTestId("editor-inspector-close").click();
  await expect(page.getByTestId("editor-inspector")).toHaveCount(0, { timeout: 2000 });
});

test("T-INS-07: Like this rings every match on the canvas and the thumb glides onto it", async ({ page }) => {
  await open(page);
  await selectPill(page);
  const like = page.getByTestId("editor-applies-like");
  await expect(like).toBeEnabled({ timeout: 15_000 });
  await expect(like.locator(".c")).toHaveText(/^\d+$/, { timeout: 15_000 });
  const n = Number(await like.locator(".c").textContent());
  expect(n).toBeGreaterThan(1);
  // Rings are drawn on what the frame shows: the pills inside its viewport (a 12th row below the fold has no box).
  const visible = await page
    .frameLocator(FRAME)
    .locator(".invoice-table .pill")
    .evaluateAll(
      (els) =>
        els.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.bottom > 0 && r.top < innerHeight;
        }).length,
    );
  expect(visible).toBeGreaterThan(1);
  expect(visible).toBeLessThanOrEqual(n);
  // The sheet opens on Like this (V3-07 at rest, AU-6): step off it and back so the pick announces and the thumb glides.
  await page.getByTestId("editor-applies-one").click();
  await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(0);
  await like.click();
  await expect(like).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(visible);
  await expect(page.getByTestId("editor-inspector-live")).toHaveText(`Applies to Like this, ${n} elements`);
  const thumb = page.getByTestId("editor-inspector-applies").locator('[data-glide="seg-thumb"]');
  await expect(thumb).toHaveCount(1);
  // After the glide settles, the thumb sits on the button.
  await expect(async () => {
    const [t, b] = await Promise.all([thumb.boundingBox(), like.boundingBox()]);
    expect(t && b).toBeTruthy();
    expect(Math.abs(t!.x - b!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(t!.width - b!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(t!.y - b!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(t!.height - b!.height)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  // Back to Everywhere: the rings go.
  await page.getByTestId("editor-applies-component").click();
  await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(0);
  // The tabs have the same gliding thumb.
  await page.getByTestId("editor-inspector-tab-code").click();
  const tabThumb = page.getByTestId("editor-inspector").locator('[role="tablist"] [data-glide="seg-thumb"]');
  await expect(tabThumb).toHaveCount(1);
  await expect(async () => {
    const [t, b] = await Promise.all([tabThumb.boundingBox(), page.getByTestId("editor-inspector-tab-code").boundingBox()]);
    expect(Math.abs(t!.x - b!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(t!.width - b!.width)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
});

test("T-INS-08: ↑ on the spacing X field steps to the next token, the frame follows, ⌘Z puts it back", async ({ page }) => {
  await open(page);
  const before = source();
  await selectPill(page);
  await unfold(page, "spacing");
  const x = page.getByTestId("editor-field-pad-x");
  await expect(x).toHaveAttribute("data-value-kind", "token");
  const from = (await chip(x).textContent())!.trim();
  expect(from).toMatch(/^space-\d+$/);
  const pill = page.frameLocator(FRAME).locator(".invoice-table .pill--overdue").first();
  const startPad = await pill.evaluate((el) => getComputedStyle(el).paddingLeft);
  await x.locator("input").focus();
  await page.keyboard.press("ArrowUp");
  await expect(chip(x)).not.toHaveText(from);
  const to = (await chip(x).textContent())!.trim();
  expect(to).toMatch(/^space-\d+$/);
  await expect(x.locator(".ed-res")).not.toHaveText(`${parseFloat(startPad)}`);
  // The frame previews in the same frame as the key, and the file follows on ↵.
  await expect(pill).not.toHaveCSS("padding-left", startPad);
  const stepped = await pill.evaluate((el) => getComputedStyle(el).paddingLeft);
  await page.keyboard.press("Enter");
  await expect.poll(source, { timeout: 15_000 }).toContain(`var(--${to})`);
  await expect(pill).toHaveCSS("padding-left", stepped, { timeout: 15_000 });
  // The change is a step in History once it has landed (the History button's dot); then ⌘Z takes it back.
  await expect(page.getByTestId("editor-steps")).toHaveAttribute("data-new", "", { timeout: 30_000 });
  await page.locator("body").press("ControlOrMeta+z");
  await expect.poll(source, { timeout: 15_000 }).toBe(before);
  await expect(pill).toHaveCSS("padding-left", startPad, { timeout: 15_000 });
});

test("T-INS-09: the fill chip opens the swatch picker on the current token; → and ↵ pick the next one", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await unfold(page, "colour");
  const fill = page.getByTestId("editor-field-fill");
  await expect(fill).toHaveAttribute("data-token", /^--color-/);
  const current = await fill.getAttribute("data-token");
  // A click on the chip: the chip lets the pointer through to the value under it, which opens the picker.
  await fill.locator("input").click();
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toHaveAttribute("data-state", "open");
  const focused = picker.locator('[role="option"][aria-selected="true"]');
  await expect(focused).toHaveCount(1);
  await expect(focused).toHaveAttribute("data-token", current!);
  // Swatches go 8 to a row.
  await expect(picker.locator(".ed-swatches")).toHaveCSS("grid-template-columns", /^(\S+\s){7}\S+$/);
  const next = await picker.locator('[role="option"][data-token]').evaluateAll((els, cur) => {
    const i = els.findIndex((e) => e.getAttribute("data-token") === cur);
    return els[i + 1]?.getAttribute("data-token") ?? null;
  }, current);
  expect(next).toBeTruthy();
  await page.keyboard.press("ArrowRight");
  await expect(focused).toHaveAttribute("data-token", next!);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-tokpick")).toHaveCount(0, { timeout: 2000 });
  await expect(chip(fill)).toHaveText(next!.replace(/^--/, ""));
  await expect(fill.locator("input")).toBeFocused();
});

test("T-INS-10: scrubbing the X field steps two tokens for 24 px; Esc before release keeps the value", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await unfold(page, "spacing");
  const x = page.getByTestId("editor-field-pad-x");
  // The demo's space scale (examples/ledgerly tokens.css): space-1 4px … space-7 48px, in order.
  const scale = ["space-1", "space-2", "space-3", "space-4", "space-5", "space-6", "space-7"];
  const from = (await chip(x).textContent())!.trim();
  expect(scale).toContain(from);
  const box = (await x.boundingBox())!;
  const y = box.y + box.height / 2;
  // Esc before release: the value is unchanged.
  await page.mouse.move(box.x + 8, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 8 + 24, y, { steps: 6 });
  await expect(chip(x)).toHaveText(scale[scale.indexOf(from) + 2]!);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(chip(x)).toHaveText(from);
  // A real scrub: 24 px to the right is two steps up the scale, held on release (and written).
  await page.mouse.move(box.x + 8, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 8 + 24, y, { steps: 6 });
  await page.mouse.up();
  await expect(chip(x)).toHaveText(scale[scale.indexOf(from) + 2]!, { timeout: 15_000 });
  await expect.poll(source, { timeout: 15_000 }).toContain(`var(--${scale[scale.indexOf(from) + 2]})`);
});

test("T-INS-11: folding Type keeps a summary on its header, and a reload keeps it folded", async ({ page }) => {
  await open(page);
  await selectPill(page);
  await unfold(page, "type");
  const head = page.getByTestId("editor-design-type-head");
  const body = page.getByTestId("editor-design-type").locator("[data-fold-body]");
  await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "false");
  await expect(body).toHaveAttribute("data-state", "closed");
  await expect(head.locator(".sum")).toHaveText(/\S/);
  await expect(head.locator(".sum")).not.toHaveText(/--|var\(/);
  // Space toggles it from the keyboard too.
  await head.focus();
  await page.keyboard.press("Space");
  await expect(head).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(head).toHaveAttribute("aria-expanded", "false");
  await expect(head).toHaveAttribute("aria-controls", /.+/);
  await page.reload();
  await expect(page.locator(FRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await selectPill(page);
  await expect(page.getByTestId("editor-design-type-head")).toHaveAttribute("aria-expanded", "false", { timeout: 15_000 });
});

test("T-INS-13: selecting at the far right of the frame makes room: the element clears the sheet by 8 px", async ({ page }) => {
  await open(page);
  // The status pills sit in the table's last column, at the frame's right edge, under where the sheet comes in.
  await select(page, ".invoice-table .pill", "StatusPill", 1, "right");
  const insp = page.getByTestId("editor-inspector");
  await expect(insp).toHaveAttribute("data-state", "open", { timeout: 15_000 });
  await expect(async () => {
    const ring = await page.locator('[data-glide="sel-ring"]').boundingBox();
    const sheet = await insp.boundingBox();
    expect(ring && sheet).toBeTruthy();
    expect(ring!.x + ring!.width).toBeLessThanOrEqual(sheet!.x - 8);
  }).toPass({ timeout: 3000 });
});

test("T-INS-14: the sheet and the picker in light and dark, and axe finds nothing on them", async ({ page }) => {
  test.setTimeout(120_000);
  const dir = process.env.INSPA_POLISH_DIR;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const insp = await selectPill(page);
    await expect(page.getByTestId("editor-design-colour-head")).toBeVisible({ timeout: 15_000 });
    const shot = async (name: string) => {
      if (dir) await insp.screenshot({ path: join(dir, `ins-${name}-${scheme}.png`) });
    };
    await shot("rest");
    await page.getByTestId("editor-applies-like").click();
    await shot("like");
    const axe = await new AxeBuilder({ page }).include('[data-testid="editor-inspector"]').analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await unfold(page, "colour");
    await page.getByTestId("editor-field-fill").locator("input").click();
    await expect(page.getByTestId("editor-tokpick")).toHaveAttribute("data-state", "open");
    if (dir) await page.screenshot({ path: join(dir, `ins-picker-${scheme}.png`) });
    const axePick = await new AxeBuilder({ page }).include('[data-testid="editor-tokpick"]').analyze();
    expect(axePick.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByTestId("editor-design-type-head").click();
    await shot("folded");
    await page.getByTestId("editor-inspector-tab-code").click();
    await shot("code");
  }
});

test("AU-6 (#1255): Applies to opens on Like this, Used on says what the scope changes, summaries end on a whole token", async ({ page }) => {
  test.setTimeout(120_000);
  const dir = process.env.INSPA_POLISH_DIR;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const insp = await selectPill(page);
    // AC1: at rest Applies to is on Like this, never Everywhere; Everywhere ≥ Like this ≥ 1.
    const like = page.getByTestId("editor-applies-like");
    await expect(like).toHaveAttribute("aria-checked", "true", {
      timeout: 15_000,
    });
    await expect(page.getByTestId("editor-applies-component")).toHaveAttribute("aria-checked", "false");
    await expect(like.locator(".c")).toHaveText(/^\d+$/, { timeout: 15_000 });
    const n = Number(await like.locator(".c").textContent());
    expect(n).toBeGreaterThanOrEqual(1);
    const every = page.getByTestId("editor-applies-component").locator(".c");
    if (await every.count()) expect(Number(await every.textContent())).toBeGreaterThanOrEqual(n);
    // AC1, one count: the selection bar's Like this reads the inspector's n (both from layers/matchingCount.ts likeThisCount).
    await expect(page.getByTestId("editor-selbar-like")).toHaveText(`Like this · ${n > 40 ? "40+" : n}`, { timeout: 15_000 });
    // At rest the canvas keeps V3-03's one ring: only a pick blooms the Like this rings (MO-INS-5).
    await expect(page.getByTestId("editor-overlay").locator("[data-like]")).toHaveCount(0);
    // AC3: the source line names the screen, not its route.
    await expect(page.getByTestId("editor-inspector-src")).toHaveText(/StatusPill\.tsx:\d+ · on Invoices$/);
    // AC2: Used on shows the screens and a sentence that follows Applies to.
    const usedOn = page.getByTestId("editor-inspector-usedon");
    await expect(usedOn.getByTestId("editor-usedon-screen").first()).toBeVisible({ timeout: 15_000 });
    const sentence = page.getByTestId("editor-usedon-sentence");
    await expect(sentence).toHaveText(`Like this changes the ${n} StatusPills like this one on Invoices only.`);
    // AC2: the thumbnail is the screen's snapshot (a loaded picture, not an empty tile), ringed as a screen this edit changes.
    const hit = usedOn.locator('[data-testid="editor-usedon-screen"].hit').first();
    await expect(hit).toBeVisible();
    const pic = hit.getByTestId("editor-usedon-thumb");
    await expect(pic).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => pic.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
    if (dir) await insp.screenshot({ path: join(dir, `au6-rest-like-${scheme}.png`) });
    await page.getByTestId("editor-applies-one").click();
    await expect(sentence).toHaveText("This one changes only this StatusPill on Invoices.");
    await page.getByTestId("editor-applies-component").click();
    await expect(sentence).toHaveText(/^Everywhere changes (all \d+ StatusPills|every StatusPill) on Invoices\.$/);
    if (dir)
      await usedOn.screenshot({
        path: join(dir, `au6-usedon-everywhere-${scheme}.png`),
      });
    await page.getByTestId("editor-applies-like").click();
    await expect(sentence).toHaveText(`Like this changes the ${n} StatusPills like this one on Invoices only.`);
    // AC1: a pick blooms the rings (MO-INS-5), one per like-this pill in view: never more than the count says.
    const rings = page.getByTestId("editor-overlay").locator("[data-like]");
    await expect(rings.first()).toBeAttached({ timeout: 15_000 });
    expect(await rings.count()).toBeLessThanOrEqual(n);
    // AC4: at 296 px every folded summary ends on a whole token or "+n", and none overflows its header.
    expect(Math.round((await insp.boundingBox())!.width)).toBeLessThanOrEqual(296);
    const sums = insp.getByTestId("editor-fold-summary");
    await expect(sums.first()).toBeVisible({ timeout: 15_000 });
    const all = await sums.evaluateAll((els) =>
      els.map((e) => ({
        text: e.textContent ?? "",
        fits: e.scrollWidth <= e.clientWidth + 0.5,
        full: e.getAttribute("title"),
      })),
    );
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) {
      expect(s.fits, `"${s.text}" fits its header`).toBe(true);
      const parts = s.text.split(" · ");
      // Each part is a whole token of the full summary, or the "+n" at the end.
      const full = (s.full ?? s.text).split(" · ");
      parts.forEach((p, i) => (i === parts.length - 1 && /^\+\d+$/.test(p) ? null : expect(full).toContain(p)));
    }
    // Layout's summary reads its keys ("W 51 · H 24"), never bare numbers.
    const layout = page.getByTestId("editor-design-layout-head").getByTestId("editor-fold-summary");
    if (await layout.count()) await expect(layout).not.toHaveText(/^\d/);
    if (dir) await insp.screenshot({ path: join(dir, `au6-folded-${scheme}.png`) });
  }
});

test("T-INS-12: inspect, run, and history share one editor-inspector DOM element via data-tenant", async ({ page }) => {
  await open(page);
  await selectPill(page);
  const slot = page.getByTestId("editor-inspector");
  await expect(slot).toHaveAttribute("data-tenant", "inspect");
  const handle = await slot.elementHandle();

  hold!.hold();
  try {
    const lines = readFileSync(join(app, "src/billing/InvoiceTable.tsx"), "utf8").split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
    await page.evaluate(
      ([src]) =>
        window.dispatchEvent(
          new CustomEvent("inspa:prompt", {
            detail: { prompt: "Inspect tenant run", selection: { src, component: "InvoiceTable", tag: "th", text: "Status" } },
          }),
        ),
      [`src/billing/InvoiceTable.tsx:${at}:11`],
    );
    const title = page.getByTestId("runs-stack").getByTestId("run-line-title").first();
    await expect(title).toBeVisible({ timeout: 5000 });
    await title.click();
    const runOpen = page.getByTestId("runs-stack").getByTestId("run-open").first();
    await expect(runOpen).toBeVisible({ timeout: 5000 });
    await runOpen.click();

    await expect(slot).toHaveAttribute("data-tenant", "run", { timeout: 5000 });
    expect(await page.evaluate((el) => el === document.querySelector('[data-testid="editor-inspector"]'), handle)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(slot).toHaveAttribute("data-tenant", "inspect", { timeout: 5000 });
    expect(await page.evaluate((el) => el === document.querySelector('[data-testid="editor-inspector"]'), handle)).toBe(true);

    await page.keyboard.press("Shift+H");
    await expect(slot).toHaveAttribute("data-tenant", "history", { timeout: 5000 });
    expect(await page.evaluate((el) => el === document.querySelector('[data-testid="editor-inspector"]'), handle)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(slot).toHaveAttribute("data-tenant", "inspect", { timeout: 5000 });
    await page.keyboard.press("ControlOrMeta+Period");
  } finally {
    hold!.release();
  }
});

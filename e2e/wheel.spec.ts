// Playwright project `wheel` (derived from this file, see e2e/projects.mjs): hold Q for the wheel at the pointer on the canvas home and in the editor: six fixed slices, release over one, release in the centre, a dimmed slice, a flick before it is drawn (#1360); starts `inspa` itself
//
// E2E for Omnibar 4 (#1360, ui-revamp §11.6), with the fake agent, on a canvas of two screens:
//
//   canvas home: hold Q over a screen → the wheel opens at the pointer, its centre names the screen,
//   six slices clockwise from the top (Ask, Options, Note, Ticket, Check, Open), the ones that don't
//   apply dimmed → release in the centre: nothing → release over a dimmed slice: nothing → move to
//   Ask and release: the omnibar on that screen → a flick toward Ask over empty canvas before the
//   wheel is drawn: the omnibar on the session → Open over a screen: the editor.
//   editor: hold Q over an element of the app → the centre names the element → Ask → the element
//   is selected and the omnibar opens on it → Open over the space around the screen: back up to
//   the canvas.
//
// No slice here opens a ticket draft, so `gh` is never run (tickets.spec.ts covers Ticket with a mocked gh).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const TWO_SCREENS = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};
const VERBS = ["ask", "options", "note", "ticket", "check", "open"] as const;
/** Clockwise from the top, 60° apart, 80px out: where to move for each slice. */
const toward = (verb: (typeof VERBS)[number]) => {
  const a = (VERBS.indexOf(verb) * Math.PI) / 3;
  return { dx: Math.sin(a) * 80, dy: -Math.cos(a) * 80 };
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-wheel-");
  seedWorkspace(app, TWO_SCREENS);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Hold Q at a point until the wheel is drawn there. */
async function holdAt(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.keyboard.down("q");
  await expect(page.getByTestId("wheel-centre")).toBeVisible();
}

test("the wheel on the canvas home and in the editor", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(baseUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  const wheel = page.getByTestId("wheel");
  const omnibar = page.getByRole("dialog", { name: "Command palette" });
  const chips = omnibar.getByRole("group", { name: "Acts on" }).getByRole("button");
  const invoices = page.locator('[data-testid="canvas-screen"][data-route="/invoices"] .ip-screen-shield');
  const box = (await invoices.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  await test.step("holding Q opens the wheel at the pointer; its centre names the screen under it", async () => {
    await page.mouse.move(at.x, at.y);
    // Not before the hold threshold (WHEEL_HOLD_MS, 200 ms): timed in the page, from the key's event to the wheel's
    // first render. Checking for no wheel from the test after the key went down raced the threshold: a test process
    // slower than 200 ms to look saw the wheel already drawn and failed (#322: wheel.spec.ts:60, runs 46204469493 and
    // 46214597052, 'Expected: 0, Received: 1').
    await page.evaluate(() => {
      const t: { down?: number; shown?: number } = {};
      (window as unknown as { __wheelTiming: typeof t }).__wheelTiming = t;
      const onDown = (e: KeyboardEvent) => {
        if (e.key === "q" && t.down === undefined) t.down = e.timeStamp;
      };
      window.addEventListener("keydown", onDown, { capture: true });
      new MutationObserver((_, o) => {
        if (t.down === undefined || !document.querySelector('[data-testid="wheel"]')) return;
        t.shown = performance.now();
        o.disconnect();
        window.removeEventListener("keydown", onDown, { capture: true });
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.down("q");
    await expect(page.getByTestId("wheel-centre")).toBeVisible();
    const timing = await page.evaluate(() => (window as unknown as { __wheelTiming: { down?: number; shown?: number } }).__wheelTiming);
    expect(timing.down, "the page saw Q go down").toBeDefined();
    expect(timing.shown, "the wheel's first render was seen").toBeDefined();
    expect(timing.shown! - timing.down!, "the wheel waits for the hold threshold").toBeGreaterThanOrEqual(190); // less clock coarsening
    await expect(wheel).toHaveAttribute("data-level", "screen");
    await expect(page.getByTestId("wheel-centre")).toContainText("Screen");
    await expect(page.getByTestId("wheel-centre")).toContainText("/invoices");
    const centre = (await page.getByTestId("wheel-centre").boundingBox())!;
    expect(Math.abs(centre.x + centre.width / 2 - at.x)).toBeLessThan(3);
    expect(Math.abs(centre.y + centre.height / 2 - at.y)).toBeLessThan(3);
  });

  await test.step("six slices in fixed positions, clockwise from the top; the ones that don't apply are dimmed, not removed", async () => {
    const angles: number[] = [];
    for (const v of VERBS) {
      const b = (await page.getByTestId(`wheel-${v}`).boundingBox())!;
      const [dx, dy] = [b.x + b.width / 2 - at.x, b.y + b.height / 2 - at.y];
      angles.push(Math.round((((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360) / 10) * 10);
    }
    expect(angles.map((a) => a % 360)).toEqual([0, 60, 120, 180, 240, 300]);
    await expect(page.getByTestId("wheel-ask")).toHaveText("Ask");
    await expect(page.getByTestId("wheel-open")).toHaveText("Open");
    // On a screen of the canvas: Options and Note need an element, Check needs the screen open.
    for (const v of ["options", "note", "check"] as const) await expect(page.getByTestId(`wheel-${v}`)).toHaveAttribute("data-disabled", "true");
    for (const v of ["ask", "ticket", "open"] as const) await expect(page.getByTestId(`wheel-${v}`)).not.toHaveAttribute("data-disabled", "true");
    // Pointer-only sugar: it adds nothing to the Tab order and is hidden from assistive technology.
    await expect(page.locator(".ip-wheel-layer")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator(".ip-wheel-layer :is(button, a, input, [tabindex])")).toHaveCount(0);
  });

  await test.step("releasing in the centre does nothing", async () => {
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("a dimmed slice is inert", async () => {
    await holdAt(page, at.x, at.y);
    const o = toward("options");
    await page.mouse.move(at.x + o.dx, at.y + o.dy);
    await expect(wheel).toHaveAttribute("data-over", "options");
    await expect(page.getByTestId("wheel-options")).not.toHaveAttribute("data-active", "true");
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("move toward Ask and release: the omnibar opens on that screen", async () => {
    await holdAt(page, at.x, at.y);
    const a = toward("ask");
    await page.mouse.move(at.x + a.dx, at.y + a.dy);
    await expect(wheel).toHaveAttribute("data-over", "ask");
    await expect(page.getByTestId("wheel-ask")).toHaveAttribute("data-active", "true");
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await expect(omnibar).toBeVisible();
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(1)).toContainText("/invoices");
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });

  await test.step("a flick toward Ask before the wheel is drawn runs it, on the session over empty canvas", async () => {
    // Empty canvas: below both screens.
    const space = (await page.getByTestId("canvas-space").boundingBox())!;
    const empty = { x: space.x + space.width / 2, y: box.y + box.height + 60 };
    await page.mouse.move(empty.x, empty.y);
    await page.keyboard.down("q");
    await page.mouse.move(empty.x, empty.y - 80);
    await page.keyboard.up("q");
    await expect(omnibar).toBeVisible();
    await expect(wheel).toHaveCount(0);
    await expect(chips).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });

  await test.step("Open over a screen goes in one level: the editor", async () => {
    await holdAt(page, at.x, at.y);
    const o = toward("open");
    await page.mouse.move(at.x + o.dx, at.y + o.dy);
    await expect(wheel).toHaveAttribute("data-over", "open");
    await page.keyboard.up("q");
    await expect(page.getByTestId("frame-header")).toBeVisible({ timeout: 30_000 });
  });

  const frame = page.frameLocator('iframe[title="Your app"]');
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const header = frame.getByRole("columnheader", { name: "Customer" });
  await test.step("in the editor: Q over an element names it; Ask selects it and opens the omnibar on it", async () => {
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    // Focus goes into the app with a click; the wheel is then held over another element.
    await expect(async () => {
      await button.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const h = (await header.boundingBox())!;
    const over = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await holdAt(page, over.x, over.y);
    await expect(wheel).toHaveAttribute("data-level", "element");
    await expect(page.getByTestId("wheel-centre")).toContainText("<InvoiceTable>");
    // An element takes Options and Note; it is not a component instance, so Open is dimmed.
    await expect(page.getByTestId("wheel-options")).not.toHaveAttribute("data-disabled", "true");
    await expect(page.getByTestId("wheel-open")).toHaveAttribute("data-disabled", "true");
    const centre = (await page.getByTestId("wheel-centre").boundingBox())!;
    expect(Math.abs(centre.x + centre.width / 2 - over.x)).toBeLessThan(4);
    expect(Math.abs(centre.y + centre.height / 2 - over.y)).toBeLessThan(4);
    const a = toward("ask");
    await page.mouse.move(over.x + a.dx, over.y + a.dy);
    await expect(wheel).toHaveAttribute("data-over", "ask");
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await expect(omnibar).toBeVisible({ timeout: 15_000 });
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(2)).toContainText("<InvoiceTable>");
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>");
  });

  await test.step("with focus in Inspa, not in the app: Q over the app still opens at the pointer, on the selected element", async () => {
    // Focus leaves the app (a control of Inspa's own takes it); the pointer goes back over the app.
    await page.getByRole("tab", { name: "Layers" }).focus();
    const h = (await header.boundingBox())!;
    const over = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await holdAt(page, over.x, over.y);
    const centre = (await page.getByTestId("wheel-centre").boundingBox())!;
    expect(Math.abs(centre.x + centre.width / 2 - over.x)).toBeLessThan(4);
    expect(Math.abs(centre.y + centre.height / 2 - over.y)).toBeLessThan(4);
    await expect(page.getByTestId("wheel-centre")).toContainText("<InvoiceTable>");
    // Release in the centre: nothing runs.
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("the wheel respects reduced motion", async () => {
    const h = (await header.boundingBox())!;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await holdAt(page, h.x + h.width / 2, h.y + h.height / 2);
    expect(await wheel.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    await page.keyboard.up("q");
    await expect(wheel).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
  });

  await test.step("Options from the wheel opens the omnibar asking for options", async () => {
    const h = (await header.boundingBox())!;
    const over = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await holdAt(page, over.x, over.y);
    const o = toward("options");
    await page.mouse.move(over.x + o.dx, over.y + o.dy);
    await expect(wheel).toHaveAttribute("data-over", "options");
    await page.keyboard.up("q");
    await expect(omnibar).toBeVisible({ timeout: 15_000 });
    await expect(omnibar.getByRole("option").nth(0)).toContainText("Ask for 3 options");
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });
});

// Playwright project `editor-screen-names` (derived from this file, see e2e/projects.mjs): readable screen names
// (#1190 AU-1; master doc › V3-02 header lane, V3-03 announce) on examples/ledgerly, behind ?editor=2,
// INSPA_AGENT=fake:
//   1. a fresh copy with no saved canvas: every route frame's header reads its name then its route in mono
//      ("Invoices /invoices"), never the route twice; at 24% the route truncates before the name does;
//   2. the Screens panel rows and the selection announcement say "Invoices", not "/invoices";
//   3. an old canvas whose label is its route reads the readable default; a typed name survives a reload.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const headers = (page: Page) => page.getByTestId("editor-frame-header");

/** Every route frame's header: its name, its route, and whether either is cut off. */
const headerTexts = (page: Page) =>
  page.locator("[data-frame]").evaluateAll((els) =>
    els
      .map((el) => {
        const h = el.querySelector(':scope > [data-testid="editor-frame-header"]');
        const b = h?.querySelector(":scope > b") as HTMLElement | null;
        const r = h?.querySelector(':scope > [data-testid="editor-frame-route"]') as HTMLElement | null;
        return {
          id: el.getAttribute("data-frame"),
          name: b?.textContent ?? "",
          route: r?.textContent ?? null,
          nameCut: b ? b.scrollWidth > b.clientWidth + 1 : false,
          routeCut: r ? r.scrollWidth > r.clientWidth + 1 : false,
        };
      })
      .filter((h) => h.name),
  );

const zoomOf = async (page: Page) => Number(((await page.getByTestId("editor-zoom-pct").textContent()) ?? "").replace("%", "")) / 100;

/** Wheel-zooms (Ctrl) about the viewport centre until the zoom is in [lo, hi] (as editor-lod.spec.ts does). */
async function zoomInto(page: Page, lo: number, hi: number) {
  const target = (lo + hi) / 2;
  await page.mouse.move(720, 450);
  for (let i = 0; i < 40; i++) {
    const z = await zoomOf(page);
    if (z >= lo && z <= hi) return z;
    const dy = Math.max(-50, Math.min(50, Math.log(z / target) * 100));
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, dy);
    await page.keyboard.up("Control");
    await expect.poll(() => zoomOf(page)).not.toBe(z);
  }
  throw new Error(`could not reach a zoom in [${lo}, ${hi}]: at ${await zoomOf(page)}`);
}

test.describe("a fresh Ledgerly (no saved canvas)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-screen-names-");
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });
  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    removeDir(app);
  });

  test("headers read Name /route, never the route twice; Screens rows use the name; a typed name survives a reload", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(headers(page).first()).toBeVisible({ timeout: 30_000 });
    // The first paint is one "Home /" frame (the app lands it on /invoices); the route scan then lays out a frame per
    // route. Wait for that layout, by the route chip alone: exactly one screen is /invoices.
    await expect(page.getByTestId("editor-frame-route").filter({ hasText: /^\/invoices$/ })).toHaveCount(1, { timeout: 30_000 });
    // ...and the Home frame's landing does not outlive it: no header says it shows another page (SR-3), so no
    // header carries a second route.
    await expect(page.getByTestId("editor-frame-landed")).toHaveCount(0);
    await expect(headers(page).filter({ hasText: "/invoices" })).toHaveCount(1);

    const all = await headerTexts(page);
    for (const h of all) {
      // Never the route twice, and never a route for a name.
      expect(h.name.startsWith("/"), `${h.id} is named ${h.name}`).toBe(false);
      if (h.route) expect(h.name).not.toBe(h.route);
    }
    const inv = all.find((h) => h.route === "/invoices")!;
    expect(inv.name).toBe("Invoices");
    const dash = all.find((h) => h.route === "/dashboard");
    if (dash) expect(dash.name).toBe("Dashboard");
    await expect(headers(page).filter({ hasText: "/invoices" }).first()).toHaveText(/^Invoices\s*\/invoices/);
    // The route is mono, the name is the 600 ink.
    const fonts = await headers(page)
      .filter({ hasText: "/invoices" })
      .first()
      .evaluate((h) => ({
        name: getComputedStyle(h.querySelector(":scope > b")!).fontWeight,
        route: getComputedStyle(h.querySelector(':scope > [data-testid="editor-frame-route"]')!).fontFamily,
      }));
    expect(fonts.name).toBe("600");
    expect(fonts.route.toLowerCase()).toContain("mono");

    // Screens panel: rows say the name.
    await page.keyboard.press("ControlOrMeta+1");
    const rows = page.getByRole("listbox", { name: "Screens" }).getByRole("option");
    await expect(rows.filter({ hasText: "Invoices" }).first()).toBeVisible();
    const rowNames = await rows.evaluateAll((els) => els.map((e) => (e.querySelector("b, .v-li-name, [data-name]") ?? e).textContent ?? ""));
    expect(rowNames.some((t) => t.startsWith("Invoices"))).toBe(true);
    expect(rowNames.every((t) => !t.trim().startsWith("/"))).toBe(true);
    await page.keyboard.press("ControlOrMeta+1");

    // ⌘P (go to a screen) lists it by its name.
    const id = inv.id!;
    await page.keyboard.press("ControlOrMeta+p");
    await expect(page.getByTestId(`composer-row-place-${id}`)).toContainText("Go to Invoices");
    await expect(page.getByTestId(`composer-row-place-${id}`)).not.toContainText("Go to /invoices");
    await page.keyboard.press("Escape");

    // Rename Invoices, reload: the typed name stays, and the route stays beside it.
    const header = page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-header");
    await header.locator("b").dblclick();
    const field = page.getByTestId("editor-frame-rename");
    await field.fill("Money in");
    await field.press("Enter");
    await expect(header.locator("b")).toHaveText("Money in");
    await expect
      .poll(
        () =>
          (JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as { screens: Array<{ id: string; label?: string }> }).screens.find(
            (s) => s.id === id,
          )?.label,
        // The save is a server round trip, like the first layout: the same budget under CI load.
        { timeout: 30_000 },
      )
      .toBe("Money in");
    await page.reload();
    await expect(page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-header").locator("b")).toHaveText("Money in", { timeout: 30_000 });
    await expect(page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-route")).toHaveText("/invoices");
  });
});

test.describe("an old canvas whose labels are routes", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-screen-names-old-");
    seedWorkspace(app, {
      schemaVersion: 2,
      screens: [
        { id: "s1", route: "/dashboard", label: "/dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "s2", route: "/invoices", label: "/invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
      ],
    });
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });
  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    removeDir(app);
  });

  test("route labels read as names; at 24% the route truncates before the name; the announcement says the name", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    const s1 = page.locator('[data-frame="s1"]').getByTestId("editor-frame-header");
    const s2 = page.locator('[data-frame="s2"]').getByTestId("editor-frame-header");
    await expect(s1).toBeVisible({ timeout: 30_000 });
    await expect(s1.locator("b")).toHaveText("Dashboard");
    await expect(s2.locator("b")).toHaveText("Invoices");
    await expect(s2.getByTestId("editor-frame-route")).toHaveText("/invoices");
    // The saved file is not rewritten: the readable name is the default, not a migration.
    const saved = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as { screens: Array<{ label?: string }> };
    expect(saved.screens.map((s) => s.label)).toEqual(["/dashboard", "/invoices"]);

    // 24%: every header's name is whole (AC 1).
    await page.keyboard.press("Shift+!");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    expect(await zoomInto(page, 0.235, 0.245)).toBeCloseTo(0.24, 1);
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    const at24 = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-frame] > [data-testid="editor-frame-header"]')).map((h) => {
        const b = h.querySelector<HTMLElement>(":scope > b")!;
        const r = h.querySelector<HTMLElement>(':scope > [data-testid="editor-frame-route"]');
        return { name: b.textContent ?? "", nameCut: b.scrollWidth > b.clientWidth + 1, route: r?.textContent ?? null };
      }),
    );
    expect(at24.map((h) => [h.name, h.route])).toEqual([
      ["Dashboard", "/dashboard"],
      ["Invoices", "/invoices"],
    ]);
    for (const h of at24) expect(h.nameCut, `${h.name} is cut at 24%`).toBe(false);
    // A header too narrow for both (a narrow frame at 24%): the route gives way first, the name stays whole.
    const squeezed = await s2.evaluate((h) => {
      const b = h.querySelector<HTMLElement>(":scope > b")!;
      const r = h.querySelector<HTMLElement>(':scope > [data-testid="editor-frame-route"]')!;
      const gap = parseFloat(getComputedStyle(h).columnGap) || 0;
      // The narrowest the other parts (chips at rest) get: measure them in a 1 px lane.
      const prev = h.style.width;
      h.style.width = "1px";
      const kids = Array.from(h.children) as HTMLElement[];
      const others = kids.filter((k) => k !== b && k !== r).reduce((n, k) => n + k.offsetWidth, 0);
      h.style.width = `${b.scrollWidth + others + gap * (kids.length - 1) + 24}px`;
      const res = { nameCut: b.scrollWidth > b.clientWidth + 1, routeW: r.clientWidth, routeFull: r.scrollWidth };
      h.style.width = prev;
      return res;
    });
    expect(squeezed.nameCut).toBe(false);

    // The selection announcement (T-SEL-12) says the screen's name: focus Invoices (F), select a status pill in it.
    await s2.click({ position: { x: 4, y: 12 } });
    await page.keyboard.press("f");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    const live = page.frameLocator('[data-frame="s2"] iframe.ed-app');
    await expect(live.locator(".pill").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
    const f = await page.locator('[data-frame="s2"] iframe.ed-app').evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const b = await live
      .locator(".pill")
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
    const pill = { x: f.x + b.x * f.k, y: f.y + b.y * f.k };
    await page.mouse.move(pill.x, pill.y);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId("editor-overlay-live")).toHaveText(/^StatusPill, component, on Invoices, /);
    await expect(page.getByTestId("editor-overlay-live")).not.toContainText("/invoices");
    expect(squeezed.routeW).toBeLessThan(squeezed.routeFull);

    // A chip fading out after a hover collapses in place: it never jumps onto the name (frame-parts.css).
    await s2.hover({ position: { x: 4, y: 10 } });
    // At 24% a 1280 frame's chips are compact, the state chip and ⋯ (AU-4 #1193).
    await expect(s2.getByTestId("editor-frame-state")).toHaveCSS("opacity", "1");
    await page.mouse.move(720, 860);
    const fading = await s2.evaluate((h) => {
      const name = h.querySelector<HTMLElement>(":scope > b")!.getBoundingClientRect();
      return Array.from(h.querySelectorAll<HTMLElement>(":scope > .v-chip")).map((c) => c.getBoundingClientRect().left >= name.right - 1);
    });
    expect(fading.every(Boolean)).toBe(true);
  });
});

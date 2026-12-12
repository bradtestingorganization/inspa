// Connectors on the editor's canvas (master doc › E05 Flow, FR-12; #742), on the Ledgerly demo with INSPA_AGENT=fake:
//   1. A connector is routed round a frame in its way (orthogonal, with rounded corners), from a dot on its source.
//   2. Strength: 35% until its frame is selected, then full. They are off by default; ⇧C (or the canvas menu) shows and hides them.
//   3. Below 15% zoom it is straight, frame to frame, with no dot.
// The connectors are the links found in Ledgerly's code (its nav links every screen to every other, each with a
// kind); a flow draws none of its own. These specs follow the nav link Dashboard → Customers (`flowLine`).
//
// Arrange by flow (master doc › E05 Flow, FR-15), in its own group with its own server and layout:
//   1. The canvas menu's Arrange by flow lays the frames left to right in navigation order, 80 px apart, from the
//      frames' top-left corner, gliding there on transform only (320 ms), and the layout is saved.
//   2. ⌘Z takes the whole arrange back in one step; so does the toast's Undo.
//   3. Reduced motion: no glide, the frames are just there.
//   4. Its own group: frames moved by hand stay put; Rearrange everything moves them (FR-15 "Respect").
//
// Canvas notes (FR-16), in their own group: N, an anchor that survives overlapping frames, Turn into a prompt.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

/** The nav link Dashboard → Customers, found in the code: Invoices stands between them. */
const FLOW = ".ed-conn-c[data-kind=link]:has([data-testid=editor-flow][data-from=s1][data-to=s3])";
const flowLine = (page: Page) => page.locator(`${FLOW} [data-testid=editor-flow]`);

// The arrows are off until asked (⇧C); these specs are about the arrows, so each page starts with them on.
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => localStorage.setItem("inspa:show-connectors", "1"));
});

test.describe("connectors (FR-12, FR-13)", () => {
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
      { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
    ],
    sections: [],
    // No flows: a flow draws no connector (#872 finding 1). The nav link Dashboard → Customers skips Invoices, which
    // stands in its way.
    flows: [],
  };

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-connectors-");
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

  test("connectors: routed round frames, strength follows the selection, ⇧C shows all, straight below 15%", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
    const line = flowLine(page);
    await expect(line).toHaveCount(1);
    await expect(line).toHaveAttribute("data-from", "s1");
    await expect(line).toHaveAttribute("data-to", "s3");

    // Routed round Invoices: it bends (rounded corners are Q segments), and its box leaves Invoices' box, header
    // included, above or below.
    const d = (await line.getAttribute("d")) ?? "";
    expect(d).toContain("Q");
    const inv = (await page.locator('[data-frame="s2"]').boundingBox())!;
    const header = (await page.locator('[data-frame="s2"]').getByTestId("editor-frame-header").boundingBox())!;
    const route = (await line.boundingBox())!;
    expect(route.y < Math.min(inv.y, header.y) || route.y + route.height > inv.y + inv.height).toBe(true);
    await expect(page.locator(`${FLOW} .ed-conn-dot`)).toHaveCount(1);

    // Strength: 35% with nothing selected, full once its source frame is selected, back to 35% when cleared.
    // The pointer rests away from the frames (on the composer): Dashboard sat under (0, 0) before the camera fitted them.
    await page.mouse.move(700, 880);
    await expect(line).toHaveAttribute("data-strength", "0.35");
    const dash = (await page.locator('[data-frame="s1"]').boundingBox())!;
    await page.mouse.click(dash.x + dash.width / 2, dash.y + dash.height / 2);
    await expect(line).toHaveAttribute("data-strength", "1");
    await page.keyboard.press("Escape");
    // Still over Dashboard, its connector stays at full strength (hover); off it, 35%.
    await expect(line).toHaveAttribute("data-strength", "1");
    await page.mouse.move(700, 880);
    await expect(line).toHaveAttribute("data-strength", "0.35");

    // ⇧C hides them all, and again brings them back.
    await page.keyboard.press("Shift+KeyC");
    await expect(page.getByTestId("editor-connectors")).toHaveCount(0);
    await page.keyboard.press("Shift+KeyC");
    await expect(line).toHaveAttribute("data-strength", "0.35");

    // Below 15% zoom: straight, frame to frame, no dot.
    const pct = page.getByTestId("editor-zoom-pct");
    for (let i = 0; i < 6; i++) {
      const now = Number.parseInt((await pct.textContent()) ?? "100", 10);
      if (now < 15) break;
      await page.keyboard.press("Control+Minus");
      await expect(pct).not.toHaveText(`${now}%`);
    }
    expect(Number.parseInt((await pct.textContent()) ?? "100", 10)).toBeLessThan(15);
    await expect(line).not.toHaveAttribute("d", /Q/);
    // Every connector, not only this one: straight and with no dot.
    expect(await page.getByTestId("editor-flow").evaluateAll((els) => els.filter((el) => /Q/.test(el.getAttribute("d") ?? "")).length)).toBe(0);
    await expect(page.locator(".ed-conn-dot")).toHaveCount(0);
  });

  /**
   * A point on the followed connector's line, in window px (the middle of its length). Another found link may run
   * bundled right beside it, its hit stroke over this point: the pointer still picks the line it is nearest.
   */
  async function pointOnConnector(page: Page): Promise<{ x: number; y: number }> {
    return page.locator(`${FLOW} [data-testid=editor-connector-hit]`).evaluate((el) => {
      const path = el as SVGPathElement;
      const p = path.getPointAtLength(path.getTotalLength() / 2);
      const m = path.getScreenCTM()!;
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    });
  }

  test("connectors: hover, live re-route on drag, select with its popover, Hide and Show hidden from the canvas menu", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The first-run welcome toast sits over the canvas's bottom-left corner, where this test right-clicks the canvas.
    await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
    const line = flowLine(page);
    // The pointer rests away from the frames first: Dashboard sat under (0, 0) before the camera fitted them, and
    // Chromium sends no pointerleave when a frame moves out from under a still pointer.
    await page.mouse.move(700, 880);
    await expect(line).toHaveAttribute("data-strength", "0.35");

    // Hovering its source frame: full strength; off it, 35% again.
    const dash = (await page.locator('[data-frame="s1"]').boundingBox())!;
    const empty = { x: dash.x + dash.width / 2, y: dash.y + dash.height + 200 };
    await page.mouse.move(dash.x + dash.width / 2, dash.y + dash.height / 2);
    await expect(line).toHaveAttribute("data-strength", "1");
    await page.mouse.move(empty.x, empty.y);
    await expect(line).toHaveAttribute("data-strength", "0.35");

    // Drag Customers well below Dashboard by its header: the route changes while the pointer is still down, and stays
    // after the drop.
    const before = await line.getAttribute("d");
    const head = (await page.locator('[data-frame="s3"]').getByTestId("editor-frame-header").boundingBox())!;
    await page.mouse.move(head.x + 20, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + 20, head.y + head.height / 2 + 150, { steps: 6 });
    await page.mouse.move(head.x + 20, head.y + head.height / 2 + 300, { steps: 6 });
    await expect.poll(() => line.getAttribute("d")).not.toBe(before);
    const during = await line.getAttribute("d");
    await page.mouse.up();
    await expect(page.locator('[data-frame="s3"]')).not.toHaveAttribute("data-moving", "");
    await expect.poll(() => line.getAttribute("d")).toBe(during);

    // A press on the connector selects it: blue, at full strength, with its popover (From, To, Found).
    const p = await pointOnConnector(page);
    await page.mouse.move(p.x, p.y);
    await expect(line).toHaveAttribute("data-strength", "1");
    // Hovering it draws a dashed blue lead from its dot to the element that navigates, and outlines that element: the
    // real Customers link in Dashboard's page (the nav list's item, found by its text since its line is shared).
    // Dashboard is live: the drag selected Customers, and the screens a selected screen links to are kept warm.
    const customers = page.locator('[data-frame="s1"] iframe').contentFrame().getByRole("link", { name: "Customers", exact: true });
    await expect(customers).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(empty.x, empty.y);
    await expect(page.getByTestId("editor-connector-lead")).toHaveCount(0);
    await page.mouse.move(p.x, p.y);
    const lead = page.getByTestId("editor-connector-lead");
    await expect(lead).toBeVisible();
    const outline = (await page.getByTestId("editor-connector-lead-box").boundingBox())!;
    const link = (await customers.boundingBox())!;
    for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(outline[k] - link[k]), `outline ${k}`).toBeLessThan(3);
    // The lead starts at the connector's dot and ends on the outline.
    const ends = await lead.locator(".ed-conn-lead-line").evaluate((el) => {
      const path = el as SVGPathElement;
      const m = path.getScreenCTM()!;
      const at = (q: DOMPoint) => ({ x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f });
      return { from: at(path.getPointAtLength(0)), to: at(path.getPointAtLength(path.getTotalLength())) };
    });
    const dot = (await page.locator(`${FLOW} .ed-conn-dot`).boundingBox())!;
    expect(Math.abs(ends.from.x - (dot.x + dot.width / 2))).toBeLessThan(2);
    expect(Math.abs(ends.from.y - (dot.y + dot.height / 2))).toBeLessThan(2);
    expect(ends.to.x).toBeGreaterThanOrEqual(link.x - 1);
    expect(ends.to.x).toBeLessThanOrEqual(link.x + link.width + 1);
    expect(ends.to.y).toBeGreaterThanOrEqual(link.y - 1);
    expect(ends.to.y).toBeLessThanOrEqual(link.y + link.height + 1);
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator(".ed-conn-c[data-selected]")).toHaveCount(1);
    const pop = page.getByTestId("editor-connector-popover");
    await expect(pop).toBeVisible();
    await expect(pop).toContainText("Dashboard");
    await expect(pop).toContainText("/customers");
    await expect(pop).toContainText("In the code");
    await expect(pop).toContainText("Link");
    // From gives the link's file and line; Go to source opens that line in the editor app (window.open is stubbed: a
    // vscode:// URL would leave the page).
    const at = pop.getByTestId("editor-connector-at");
    await expect(at).toHaveText(/^[\w.-]+\.(tsx|jsx|ts|js):\d+$/);
    const label = (await at.textContent())!;
    await page.evaluate(() => {
      window.open = ((u: string) => {
        (window as unknown as { __opened: string }).__opened = u;
        return null;
      }) as typeof window.open;
    });
    const go = pop.getByRole("button", { name: "Go to source" });
    await expect(go).not.toHaveAttribute("aria-disabled", "true");
    await go.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __opened?: string }).__opened ?? "")).toMatch(/^vscode:\/\/file\//);
    const opened = await page.evaluate(() => (window as unknown as { __opened: string }).__opened);
    expect(opened.endsWith(`/${label}`)).toBe(true);
    // It names a real file of the project: the path is absolute, from the daemon's root.
    // (On Windows the path is `C:/...`, with no leading slash.)
    const named = opened.slice("vscode://file/".length).replace(/:\d+(:\d+)?$/, "");
    const file = /^[A-Za-z]:/.test(named) ? named : "/" + named;
    expect(file.startsWith(app.replaceAll("\\", "/")), `${file} is in the project`).toBe(true);
    expect(existsSync(file), `${file} exists`).toBe(true);
    // The connector is the selection: no frame is selected with it.
    await expect(page.locator("[data-frame][data-selected]")).toHaveCount(0);

    // Hide: it leaves the canvas; the canvas menu's Show hidden connectors brings it back.
    await page.getByTestId("editor-connector-hide").click();
    await expect(line).toHaveCount(0);
    await expect(pop).toHaveCount(0);
    await page.mouse.click(empty.x, empty.y, { button: "right" });
    await page.getByRole("menuitem", { name: /Show hidden connectors/ }).click();
    await expect(line).toHaveCount(1);

    // Show connectors from the canvas menu is ⇧C: here they are on, so it hides them.
    await page.mouse.click(empty.x, empty.y, { button: "right" });
    await page.getByRole("menuitem", { name: /Show connectors/ }).click();
    await expect(page.getByTestId("editor-connectors")).toHaveCount(0);
  });
});

// Arrange by flow respects hand-moved frames (E05 FR-15 "Respect"), with its own server and layout:
//   1. A frame moved by hand since the last arrange stays put when Arrange by flow runs again; the toast says so.
//   2. The canvas menu then offers Rearrange everything, which moves it into its place too; ⌘Z takes that back in one
//      step, to where the hand put it.
//   3. A canvas with no frame moved by hand has no Rearrange everything.
test.describe("Arrange by flow respects hand-moved frames (FR-15)", () => {
  // Scattered, and out of flow order: Dashboard → Invoices → Customers.
  const screen = (id: string, route: string, label: string, x: number, y: number) => ({
    id,
    route,
    label,
    viewport: "desktop",
    x,
    y,
    w: 1280,
    h: 800,
  });
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      screen("s1", "/dashboard", "Dashboard", 0, 0),
      screen("s2", "/invoices", "Invoices", 2900, 1400),
      screen("s3", "/customers", "Customers", 1500, 2400),
    ],
    sections: [],
    flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
  };
  const START = { s1: [0, 0], s2: [2900, 1400], s3: [1500, 2400] };
  const ARRANGED = { s1: [0, 0], s2: [1360, 0], s3: [2720, 0] };

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-arrange-respect-");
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

  const places = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) => [
          f.dataset.frame,
          [parseFloat(f.style.left), parseFloat(f.style.top)],
        ]),
      ),
    );

  /**
   * A point on the empty canvas: no frame, island or connector under it. The first open fits the camera once the frames
   * are there (CS-1): until it has, the first frame can fill the window, so this waits for the fit (or a camera at rest
   * that shows some canvas), not for a fixed time.
   */
  const emptyPoint = async (page: Page) => {
    let at: { x: number; y: number } | null = null;
    await expect
      .poll(
        async () =>
          (at = await page.evaluate(() => {
            if (document.querySelector("[data-testid=editor-canvas][data-flying]")) return null;
            for (let y = 120; y < innerHeight - 120; y += 40)
              for (let x = 120; x < innerWidth - 120; x += 40) {
                const el = document.elementFromPoint(x, y) as HTMLElement | null;
                if (el && (el.dataset.testid === "editor-canvas" || el.dataset.testid === "editor-world")) return { x, y };
              }
            return null;
          })),
        { message: "no empty canvas point", timeout: 15_000 },
      )
      .not.toBeNull();
    return at!;
  };

  async function openCanvasMenu(page: Page) {
    const at = await emptyPoint(page);
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y, { button: "right" });
    return page.getByRole("menu");
  }

  async function savedPlaces(): Promise<Record<string, number[]>> {
    const r = await fetch(new URL("/api/workspace", baseUrl));
    const { workspace } = (await r.json()) as { workspace: { screens: { id: string; x: number; y: number }[] } };
    return Object.fromEntries(workspace.screens.map((s) => [s.id, [s.x, s.y]]));
  }

  test("a frame moved by hand stays on the next arrange; Rearrange everything moves it, ⌘Z puts it back", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
    await page.mouse.move(720, 880);
    expect(await places(page)).toEqual(START);

    // No frame moved by hand yet: no Rearrange everything.
    let menu = await openCanvasMenu(page);
    await expect(menu.getByRole("menuitem", { name: /Arrange by flow/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: /Arrange by flow/ }).click();
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await expect.poll(savedPlaces).toEqual(ARRANGED);

    // Move Customers by hand, by its header.
    await page.keyboard.press("Shift+Digit1");
    const head = (await page.locator('[data-frame="s3"]').getByTestId("editor-frame-header").boundingBox())!;
    await page.mouse.move(head.x + 20, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + 20, head.y + head.height / 2 + 80, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await places(page)).s3).not.toEqual(ARRANGED.s3);
    const byHand = (await places(page)).s3!;
    await expect.poll(async () => (await savedPlaces()).s3).toEqual(byHand);

    // Arrange by flow again: Customers stays where the hand put it, and the toast says so.
    menu = await openCanvasMenu(page);
    await menu.getByRole("menuitem", { name: /Arrange by flow/ }).click();
    await expect(page.getByText("Already arranged by flow · 1 frame you moved stays")).toBeVisible();
    expect((await places(page)).s3).toEqual(byHand);

    // Rearrange everything is offered now, and moves it into its place.
    menu = await openCanvasMenu(page);
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Paste⌘V",
      "Add a draft",
      "Add a noteN",
      "Arrange by flow",
      "Rearrange everything",
      "Crit deck…",
      "Show connectors⇧C",
      "Show hidden connectors",
      "Fit all⇧1",
    ]);
    await menu.getByRole("menuitem", { name: /Rearrange everything/ }).click();
    await expect.poll(() => places(page)).toEqual(ARRANGED);
    await expect(page.getByText("Rearranged everything")).toBeVisible();
    await expect.poll(savedPlaces).toEqual(ARRANGED);

    // Nothing is moved by hand any more: the menu is back to Arrange by flow alone.
    menu = await openCanvasMenu(page);
    await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // ⌘Z takes the rearrange back in one step: Customers goes back where the hand put it, and is moved by hand again.
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await places(page)).s3).toEqual(byHand);
    await expect.poll(async () => (await savedPlaces()).s3).toEqual(byHand);
    menu = await openCanvasMenu(page);
    await expect(menu.getByRole("menuitem", { name: /Rearrange everything/ })).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test.describe("Arrange by flow (FR-15)", () => {
  // Scattered, and out of flow order: Dashboard → Invoices → Customers.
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
        x: 2900,
        y: 1400,
        w: 1280,
        h: 800,
      },
      {
        id: "s3",
        route: "/customers",
        label: "Customers",
        viewport: "desktop",
        x: 1500,
        y: 2400,
        w: 1280,
        h: 800,
      },
    ],
    sections: [],
    flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
  };
  const START = { s1: [0, 0], s2: [2900, 1400], s3: [1500, 2400] };
  const ARRANGED = { s1: [0, 0], s2: [1360, 0], s3: [2720, 0] };

  // One server and one layout for both tests: each puts the layout back, and they run one after the other.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-arrange-");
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

  const places = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) => [
          f.dataset.frame,
          [parseFloat(f.style.left), parseFloat(f.style.top)],
        ]),
      ),
    );

  /**
   * A point on the empty canvas: no frame, island or connector under it. The first open fits the camera once the frames
   * are there (CS-1): until it has, the first frame can fill the window, so this waits for the fit (or a camera at rest
   * that shows some canvas), not for a fixed time.
   */
  const emptyPoint = async (page: Page) => {
    let at: { x: number; y: number } | null = null;
    await expect
      .poll(
        async () =>
          (at = await page.evaluate(() => {
            if (document.querySelector("[data-testid=editor-canvas][data-flying]")) return null;
            for (let y = 120; y < innerHeight - 120; y += 40)
              for (let x = 120; x < innerWidth - 120; x += 40) {
                const el = document.elementFromPoint(x, y) as HTMLElement | null;
                if (el && (el.dataset.testid === "editor-canvas" || el.dataset.testid === "editor-world")) return { x, y };
              }
            return null;
          })),
        { message: "no empty canvas point", timeout: 15_000 },
      )
      .not.toBeNull();
    return at!;
  };

  async function arrangeFromMenu(page: Page) {
    const at = await emptyPoint(page);
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menuitem", { name: /Arrange by flow/ }).click();
  }

  async function savedPlaces(): Promise<Record<string, number[]>> {
    const r = await fetch(new URL("/api/workspace", baseUrl));
    const { workspace } = (await r.json()) as {
      workspace: { screens: { id: string; x: number; y: number }[] };
    };
    return Object.fromEntries(workspace.screens.map((s) => [s.id, [s.x, s.y]]));
  }

  test.describe("with motion", () => {
    // The suite runs with reduced motion on (playwright.config.ts); the glide needs it off.
    test.use({ contextOptions: { reducedMotion: "no-preference" } });
    test("Arrange by flow: navigation order, a transform glide, saved; ⌘Z and Undo take it back in one step", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(new URL("/", baseUrl).toString());
      await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
        timeout: 30_000,
      });
      await page.mouse.move(720, 880);
      expect(await places(page)).toEqual(START);

      await arrangeFromMenu(page);
      // The frames are at their new places at once; a transform carries them there (Dashboard is already in place).
      // Only the arrange's own animations: a frame's arrival fade (translate, opacity) can still be running here.
      const glides = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("[data-testid=editor-frame]")).map((f) =>
          f
            .getAnimations()
            .filter((a) => a.id === "ed-arrange")
            .map((a) => ({
              props: Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).filter(
                (k) => !["offset", "easing", "composite", "computedOffset"].includes(k),
              ),
              ms: (a.effect as KeyframeEffect).getTiming().duration,
            })),
        ),
      );
      expect(glides[0]).toEqual([]);
      for (const g of glides.slice(1)) expect(g).toEqual([{ props: ["transform"], ms: 320 }]);
      await expect.poll(() => places(page)).toEqual(ARRANGED);
      await expect(page.getByText("Arranged by flow")).toBeVisible();
      await expect.poll(savedPlaces).toEqual(ARRANGED);
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.id === "ed-arrange").length)).toBe(0);

      // ⌘Z: every frame back, in one step; a second ⌘Z has no arrange left to take back.
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => places(page)).toEqual(START);
      await expect.poll(savedPlaces).toEqual(START);

      // The toast's Undo does the same.
      await arrangeFromMenu(page);
      await expect.poll(() => places(page)).toEqual(ARRANGED);
      await page.getByRole("button", { name: "Undo" }).last().click();
      await expect.poll(() => places(page)).toEqual(START);
      await expect.poll(savedPlaces).toEqual(START);
    });
  });

  test.describe("reduced motion", () => {
    test.use({ contextOptions: { reducedMotion: "reduce" } });
    test("Arrange by flow: no glide, the frames are just there", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(new URL("/", baseUrl).toString());
      await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
        timeout: 30_000,
      });
      await page.mouse.move(720, 880);
      expect(await places(page)).toEqual(START);
      await arrangeFromMenu(page);
      expect(await page.evaluate(() => document.getAnimations().filter((a) => a.id === "ed-arrange").length)).toBe(0);
      await expect.poll(() => places(page)).toEqual(ARRANGED);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => places(page)).toEqual(START);
      await expect.poll(savedPlaces).toEqual(START);

      // A frame moved by hand after an arrange makes it no longer the last step: ⌘Z leaves the arrange alone.
      await arrangeFromMenu(page);
      await expect.poll(() => places(page)).toEqual(ARRANGED);
      await page.keyboard.press("Shift+Digit1");
      const head = (await page.locator('[data-frame="s3"]').getByTestId("editor-frame-header").boundingBox())!;
      await page.mouse.move(head.x + 20, head.y + head.height / 2);
      await page.mouse.down();
      await page.mouse.move(head.x + 20, head.y + head.height / 2 + 60, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await places(page)).s3).not.toEqual(ARRANGED.s3);
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForTimeout(300);
      expect((await places(page)).s2).toEqual(ARRANGED.s2);
    });
  });
});

test.describe("Flows (FR-14)", () => {
  // Four screens in a row and no flow yet: the flow is made on the canvas.
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1360, y: 0, w: 1280, h: 800 },
      { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2720, y: 0, w: 1280, h: 800 },
      { id: "s4", route: "/settings", label: "Settings", viewport: "desktop", x: 4080, y: 0, w: 1280, h: 800 },
    ],
    sections: [],
  };

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-flows-");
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

  test("Flows: New flow from frames selected in order, pick it (dimming, numbers, narrowed list), Play with → ←, saved", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(4, { timeout: 30_000 });
    // Flows are their own rail tab (⌘2, #881).
    await page.keyboard.press("ControlOrMeta+2");
    await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "flows");
    await expect(page.getByTestId("flows-none")).toBeVisible();
    // Nothing selected: + New says what to do first.
    await expect(page.getByTestId("flows-new")).toHaveAttribute("aria-disabled", "true");
    // The panel is closed while frames are clicked: it sits over Dashboard's header.
    await page.keyboard.press("ControlOrMeta+2");
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);

    // Select Customers, then ⇧ Dashboard, then ⇧ Invoices: the flow walks them in that order.
    const header = (id: string) => page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-header");
    await header("s3").click({ position: { x: 30, y: 8 } });
    await header("s1").click({ position: { x: 30, y: 8 }, modifiers: ["Shift"] });
    await header("s2").click({ position: { x: 30, y: 8 }, modifiers: ["Shift"] });
    await expect(page.locator("[data-testid=editor-frame][data-selected]")).toHaveCount(3);
    await page.keyboard.press("ControlOrMeta+2");
    await expect(page.getByTestId("flows-new")).not.toHaveAttribute("aria-disabled", "true");
    await page.getByTestId("flows-new").click();
    await page.getByTestId("flows-name").fill("Get paid");
    await page.getByTestId("flows-name").press("Enter");

    // The new flow is picked: its row with 3 steps, the fourth frame dimmed to 30%, ink numbers in step order.
    const row = page.getByTestId("flows-row");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(row).toContainText("Get paid");
    await expect(row).toContainText("3");
    await expect(page.locator("[data-testid=editor-frame][data-dim]")).toHaveCount(1);
    await expect(page.locator('[data-frame="s4"]')).toHaveCSS("opacity", "0.3");
    await expect(page.locator('[data-frame="s3"]').getByTestId("editor-step")).toHaveText("1");
    await expect(page.locator('[data-frame="s1"]').getByTestId("editor-step")).toHaveText("2");
    await expect(page.locator('[data-frame="s2"]').getByTestId("editor-step")).toHaveText("3");
    // The picked flow expands to its steps in the Flows panel, in step order.
    await expect(page.getByTestId("flows-step")).toHaveCount(3);
    expect(await page.getByTestId("flows-step").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.frameId))).toEqual(["s3", "s1", "s2"]);
    // The Screens list (⌘1) narrows to the flow, in step order, numbered; it has no Flows section of its own.
    await page.keyboard.press("ControlOrMeta+1");
    const rows = page.getByTestId("screens-row");
    await expect(rows).toHaveCount(3);
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.frameId))).toEqual(["s3", "s1", "s2"]);
    await expect(page.getByTestId("screens-step")).toHaveText(["1", "2", "3"]);
    await expect(page.getByTestId("flows-row")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+2");

    // Saved in inspa/canvas.json, shared with the team.
    await expect
      .poll(async () => {
        const r = await fetch(new URL("/api/workspace", baseUrl));
        const { workspace } = (await r.json()) as { workspace: { flows?: { name: string; screens: string[] }[] } };
        return workspace.flows?.map((f) => [f.name, f.screens]);
      })
      .toEqual([["Get paid", ["s3", "s1", "s2"]]]);

    // Play: full-window, → and ← step (held at the ends), Escape goes back with the flow still picked.
    await page.getByTestId("flows-play").click();
    const play = page.getByTestId("flow-play");
    await expect(play).toBeVisible();
    const step = page.getByTestId("flow-play-step");
    await expect(step).toHaveText("1 of 3 · Customers");
    await expect(page.getByTestId("flow-play-frame")).toHaveAttribute("src", /\/customers\?__inspa_present=1$/);
    await page.keyboard.press("ArrowRight");
    await expect(step).toHaveText("2 of 3 · Dashboard");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(step).toHaveText("3 of 3 · Invoices");
    await page.keyboard.press("ArrowLeft");
    await expect(step).toHaveText("2 of 3 · Dashboard");
    const box = (await play.boundingBox())!;
    expect([box.width, box.height]).toEqual([1440, 900]);
    await page.keyboard.press("Escape");
    await expect(play).toHaveCount(0);
    await expect(row).toHaveAttribute("aria-pressed", "true");

    // Picking it again puts it down: no dimming, no numbers, the whole list.
    await row.click();
    await expect(page.locator("[data-testid=editor-frame][data-dim]")).toHaveCount(0);
    await expect(page.getByTestId("editor-step")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+1");
    await expect(rows).toHaveCount(4);

    // Remove a step: the × on a step row (and ⌫ on it) and the canvas badge's × take one screen out; the screen stays; Undo puts it back in place.
    const flowScreens = async () =>
      ((await (await fetch(new URL("/api/workspace", baseUrl))).json()) as { workspace: { flows?: { screens: string[] }[] } }).workspace.flows?.[0]?.screens;
    await page.keyboard.press("ControlOrMeta+2");
    await row.click();
    await page.getByTestId("flows-list").getByRole("button", { name: "Remove Dashboard from Get paid" }).click();
    await expect(page.getByTestId("flows-step")).toHaveCount(2);
    await expect(page.getByText("Removed Dashboard from Get paid")).toBeVisible();
    await expect(page.getByTestId("editor-frame")).toHaveCount(4);
    await expect.poll(flowScreens).toEqual(["s3", "s2"]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("flows-step")).toHaveCount(3);
    expect(await page.getByTestId("flows-step").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.frameId))).toEqual(["s3", "s1", "s2"]);
    await expect.poll(flowScreens).toEqual(["s3", "s1", "s2"]);
    await page.getByTestId("flows-step").nth(2).focus();
    await page.keyboard.press("Delete");
    await expect.poll(flowScreens).toEqual(["s3", "s1"]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(flowScreens).toEqual(["s3", "s1", "s2"]);
    // On the canvas the badge on a frame has the same ×.
    await page.keyboard.press("ControlOrMeta+2");
    const badge = page.locator('[data-testid=editor-frame][data-frame="s1"] [data-testid=editor-step]');
    await badge.hover();
    await page.locator('[data-frame="s1"] [data-testid=editor-step-remove]').click();
    await expect.poll(flowScreens).toEqual(["s3", "s2"]);
    await expect(page.locator('[data-testid=editor-frame][data-frame="s1"]')).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(flowScreens).toEqual(["s3", "s1", "s2"]);
    await page.keyboard.press("ControlOrMeta+2");
    // The last step asks Delete flow? instead (the flow is never left empty).
    await page.getByTestId("flows-step-remove").nth(2).click();
    await page.getByTestId("flows-step-remove").nth(1).click();
    await expect.poll(flowScreens).toEqual(["s3"]);
    await page.getByTestId("flows-step-remove").click();
    await expect(page.getByTestId("flows-delete-confirm")).toContainText("Delete flow?");
    await page.getByTestId("flows-delete-no").click();
    await expect.poll(flowScreens).toEqual(["s3"]);
    // Newest Undo first, then the older one: the flow is whole again.
    await page.getByRole("button", { name: "Undo" }).last().click();
    await page.getByRole("button", { name: "Undo" }).first().click();
    await expect.poll(flowScreens).toEqual(["s3", "s1", "s2"]);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await page.getByTestId("flows-row").click();
    await page.keyboard.press("ControlOrMeta+1");

    // Delete flow: the menu asks first (the screens stay), ⌫ on the row asks the same, and the toast's Undo brings it back.
    await page.keyboard.press("ControlOrMeta+2");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /Delete flow/ }).click();
    await expect(page.getByTestId("flows-delete-confirm")).toContainText("Delete flow? The screens stay.");
    await page.getByTestId("flows-delete-no").click();
    await expect(row).toHaveCount(1);
    await row.focus();
    await page.keyboard.press("Backspace");
    await page.getByTestId("flows-delete-yes").click();
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId("editor-frame")).toHaveCount(4);
    await expect(page.getByText("Flow deleted")).toBeVisible();
    await expect
      .poll(async () => ((await (await fetch(new URL("/api/workspace", baseUrl))).json()) as { workspace: { flows?: unknown[] } }).workspace.flows ?? [])
      .toEqual([]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Get paid");
    await expect
      .poll(async () => ((await (await fetch(new URL("/api/workspace", baseUrl))).json()) as { workspace: { flows?: unknown[] } }).workspace.flows?.length)
      .toBe(1);
  });
});

// Canvas notes (E05 FR-16, #742), with their own server and layout:
//   1. N puts a note under the pointer, anchored to the frame there; it takes the keyboard.
//   2. A frame dropped over the note doesn't take it: moving the note's own frame carries it, live and in the saved
//      layout, so after a reload it is still on that frame at the same place.
//   3. Right-click › Turn into a prompt: its text goes to the composer (nothing is sent) and the note goes.
test.describe("Canvas notes (FR-16)", () => {
  // Invoices sits below and to the left of Dashboard: dragged straight up, it covers Dashboard's top-left corner but
  // not its header.
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: -1100, y: 900, w: 1280, h: 800 },
    ],
    sections: [],
  };

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-notes-");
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

  // Grabbed `from` px into the header, by its name (its chips on the right are buttons).
  const dragHeader = async (page: Page, id: string, from: number, dx: number, dy: number) => {
    const head = (await page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-header").boundingBox())!;
    const x = head.x + from;
    const y = head.y + head.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator(`[data-frame="${id}"]`)).not.toHaveAttribute("data-moving", "");
  };

  test("canvas notes: Add a note anchors to the frame, a frame dropped over it doesn't take it, Turn into a prompt", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
    const dash = page.locator('[data-frame="s1"]');
    const fb = (await dash.boundingBox())!;
    // N is the Draw tool's sticky note now; this note is the menu's "Add a note", put where the pointer last was: the
    // menu opens on empty canvas (Paste, Add a draft, Add a note: E03 SH-1), ↓ ↓ ↓ highlights Add a note, the pointer
    // moves onto Dashboard, and ↵ runs it.
    await page.mouse.click(5, 895, { button: "right" });
    const ctx = page.getByTestId("editor-context-menu");
    await expect(ctx.getByRole("menuitem").nth(2)).toHaveText(/^Add a note/);
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(ctx.getByTestId("editor-ctx-note")).toHaveAttribute("data-highlighted", "");
    await page.mouse.move(fb.x + 30, fb.y + 30);
    await page.keyboard.press("Enter");
    const note = page.getByTestId("editor-note");
    await expect(note).toHaveCount(1);
    await expect(note).toHaveAttribute("data-anchor", "s1");
    const text = note.getByRole("textbox", { name: "Note" });
    await expect(text).toBeFocused();
    await page.keyboard.type("Check the totals on narrow screens");
    await page.keyboard.press("Escape");
    await expect(text).not.toBeFocused();
    const nb = (await note.boundingBox())!;

    // Invoices dragged up over the note's corner: the note stays where it is, on Dashboard.
    const inv = (await page.locator('[data-frame="s2"]').boundingBox())!;
    await dragHeader(page, "s2", 20, 0, fb.y + 12 - inv.y);
    const over = (await page.locator('[data-frame="s2"]').boundingBox())!;
    expect(
      over.x <= nb.x && over.x + over.width >= nb.x && over.y <= nb.y && over.y + over.height >= nb.y,
      `Invoices ${JSON.stringify(over)} covers the note's corner ${JSON.stringify(nb)} (was ${JSON.stringify(inv)})`,
    ).toBe(true);
    await expect.poll(async () => Math.round((await note.boundingBox())!.y)).toBe(Math.round(nb.y));

    // Dashboard dragged right: its note goes with it, and the saved layout agrees after a reload.
    // Re-read Dashboard after Invoices opened the inspector (which pans the camera), and grab clear of Invoices.
    const cover = (await page.locator('[data-frame="s2"]').boundingBox())!;
    const fbNow = (await dash.boundingBox())!;
    await dragHeader(page, "s1", cover.x + cover.width - fbNow.x + 24, 300, 0);
    // Selecting 1280px Dashboard with Inspector open triggers clearShift (~143px left camera pan), so check world displacement.
    expect(await dash.evaluate((el) => Number.parseFloat(el.style.left))).toBeGreaterThan(200);
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await expect
      .poll(async () => {
        const fb2 = (await dash.boundingBox())!;
        return Math.abs((await note.boundingBox())!.x - fb2.x - (nb.x - fb.x));
      })
      .toBeLessThan(2);
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    const again = page.getByTestId("editor-note");
    await expect(again).toHaveCount(1, { timeout: 30_000 });
    await expect(again).toHaveAttribute("data-anchor", "s1");
    await expect(again.getByRole("textbox", { name: "Note" })).toHaveValue("Check the totals on narrow screens");

    // Right-click › Turn into a prompt: the composer has the text, not sent; the note is gone, also after a reload.
    await again.click({ button: "right" });
    const menu = page.getByTestId("editor-context-menu");
    await expect(menu.getByRole("menuitem")).toHaveText(["Turn into a prompt"]);
    await menu.getByRole("menuitem", { name: "Turn into a prompt" }).click();
    const composer = page.getByRole("textbox", { name: "Composer" });
    await expect(composer).toHaveValue("Check the totals on narrow screens");
    await expect(composer).toBeFocused();
    await expect(page.getByTestId("editor-note")).toHaveCount(0);
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.waitForTimeout(1000);
    await expect(page.getByTestId("editor-note")).toHaveCount(0);
  });
});

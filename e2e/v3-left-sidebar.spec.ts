// V3-06 Left sidebar (master doc › Canvas screens › V3-06 LeftSidebar; #1089 P4): the rail and its panel are one
// island (`editor-side`). Opening a panel grows the island from the 44 px rail to rail + 1 px + the 248 px panel,
// revealed by clip-path; switching panels keeps the shape; one marker glides between rail buttons and one highlight
// glides through each list. Five panels on ⌘1 to ⌘5: Screens, Flows, Layers, Library, Checks. There is no Decisions
// panel (master doc › Decisions log, "Picks in History", which supersedes V3-06's PN-10 and ⌘6; PN-10x).
// examples/ledgerly with the real daemon and the FakeAgent (INSPA_AGENT=fake); T-LS-01/02 are unit tests
// (panels/store.test.ts, panels/geometry.test.ts) and T-LS-14 is in e2e/v3-motion.spec.ts.
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const SCREENS = ["/dashboard", "/invoices", "/customers", "/settings", "/invoices/new", "/reports"];
const WORKSPACE = {
  schemaVersion: 2,
  screens: SCREENS.map((route, i) => ({
    id: `s${i + 1}`,
    route,
    label: route,
    viewport: "desktop",
    x: (i % 3) * 1440,
    y: Math.floor(i / 3) * 1000,
    w: 1280,
    h: 800,
  })),
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "default" });
// The motion this board specifies is on (the config's default is reduced motion); T-LS-14's reduced run is in v3-motion.
test.use({ reducedMotion: "no-preference" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-left-sidebar-");
  seedWorkspace(app, WORKSPACE);
  // T-LS-10 needs a finding Fix can write: the board's own "13px gap in PageHeader" (nearest space-3), in the copy only.
  const header = join(app, "src/layout/PageHeader.css");
  writeFileSync(header, readFileSync(header, "utf8").replace("gap: var(--space-4);", "gap: 13px;"));
  execFileSync("git", ["commit", "-qam", "an off-token gap for T-LS-10", "--no-gpg-sign"], { cwd: app });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ repoLinked: true }),
    }),
  );
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the defaults hold.
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, {
    timeout: 30_000,
  });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
};
const width = async (l: Locator) => (await box(l)).width;

/**
 * Waits for the camera to be at rest: the world layer says still (V3-02 › DOM contract) and its transform holds for ten
 * frames running, so a glide that starts a frame late (afterFrame) counts as moving too. Under a 4x CPU throttle the
 * ⇧1 fit and the selection's own glide are still running when a panel opens, and any other camera write stops the
 * rail's shift where it is (flights.ts), so T-LS-07 waits for the camera a person would see settle first (#1699).
 */
async function cameraStill(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const w = document.querySelector<HTMLElement>("[data-world]");
        let last = "";
        let same = 0;
        const t0 = performance.now();
        const tick = () => {
          const t = w?.style.transform ?? "";
          same = t === last && w?.dataset.state === "still" ? same + 1 : 0;
          last = t;
          // A camera that never rests gives up after 10 s, so the box assertion after it names what is wrong.
          if (same >= 10 || performance.now() - t0 > 10_000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

test("T-LS-04: the rail is inside one island, 44 wide; ⌘1 grows it to 293 with Screens, ⌘1 again pulls it back", async ({ page }) => {
  await open(page);
  const side = page.getByTestId("editor-side");
  await expect(side.getByTestId("editor-rail")).toBeVisible();
  expect(Math.abs((await width(side)) - 44)).toBeLessThanOrEqual(1);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  await expect(side).toHaveAttribute("data-motion", "glide");
  await expect(side).toHaveAttribute("data-panel", "screens");
  expect(Math.abs((await width(side)) - 293)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("editor-panel").getByRole("heading", { name: "Screens" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "closed");
  await expect.poll(async () => Math.round(await width(side))).toBeLessThanOrEqual(45);
  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
});

test("T-LS-05: switching ⌘1 → ⌘3 keeps the island's width; one rail-active marker glides to Layers", async ({ page }) => {
  await open(page);
  const side = page.getByTestId("editor-side");
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  const widths = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const out: number[] = [];
        const tick = () => {
          const el = document.querySelector<HTMLElement>('[data-testid="editor-side"]');
          if (el) out.push(el.getBoundingClientRect().width);
          if (out.length >= 10) return resolve(out);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.keyboard.press("ControlOrMeta+3");
  for (const w of await widths) expect(Math.abs(w - 293)).toBeLessThanOrEqual(1);
  await expect(side).toHaveAttribute("data-panel", "layers");
  const marker = side.locator('[data-glide="rail-active"]');
  await expect(marker).toHaveCount(1);
  await expect(async () => {
    const m = await box(marker);
    const b = await box(page.getByTestId("rail-layers"));
    expect(Math.abs(m.y - b.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.x - b.x)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
});

test("T-LS-06: one highlight glides through the Screens list; rows have no hover fill of their own", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  const list = page.getByTestId("screens-list");
  const rows = list.getByTestId("screens-row");
  await expect(rows).toHaveCount(SCREENS.length);
  const pill = list.locator('[data-glide="list-hover"]');
  for (const n of [2, 4]) {
    await rows.nth(n).hover();
    await expect(pill).toHaveCount(1);
    await expect(async () => {
      const done = await pill.evaluate((el) => el.getAnimations().every((a) => a.playState === "finished"));
      expect(done).toBe(true);
      const p = await box(pill);
      const r = await box(rows.nth(n));
      expect(Math.abs(p.y - r.y)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 3000 });
    const bg = await rows.nth(n).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(bg);
  }
});

test("T-LS-07: opening a panel never covers the selected frame: the camera makes room", async ({ page }) => {
  await open(page);
  // Fit all puts the left column of frames near the window's left edge, under where the panel opens.
  await page.mouse.click(720, 880);
  await page.keyboard.press("Shift+1");
  const frame = page.locator('[data-frame="s1"]');
  await frame.getByTestId("editor-frame-header").click({ position: { x: 24, y: 10 } });
  await expect(frame).toHaveAttribute("data-selected", "");
  await cameraStill(page);
  const side = page.getByTestId("editor-side");
  const t0 = await page.evaluate(() => performance.now());
  await page.keyboard.press("ControlOrMeta+1");
  await expect(side).toHaveAttribute("data-state", "open");
  // The rail's shift (MO-LS-4, flights.ts) is a "panel" move in the camera trace. Under a 4x CPU throttle mounting the
  // panel holds the main thread for seconds, so the shift's first frame can land well after data-state="open" (3.5 s in a
  // local throttled run): wait for the shift to start, then for the camera to come to rest, and read the boxes once.
  await expect
    .poll(() =>
      page.evaluate((since) => {
        const w = window as unknown as {
          __inspaCameraTrace?: () => { t: number; kind: string }[];
        };
        return (w.__inspaCameraTrace?.() ?? []).some((m) => m.t > since && m.kind === "panel");
      }, t0),
    )
    .toBe(true);
  await cameraStill(page);
  const s = await box(side);
  const f = await box(frame.getByTestId("editor-frame-header"));
  expect(f.x).toBeGreaterThanOrEqual(s.x + s.width + 8);
});

test("T-LS-12: the panel's edge resizes it, snaps to 248 within 8 px, takes arrows and Home, and the width persists", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  const side = page.getByTestId("editor-side");
  await expect(side).toHaveAttribute("data-state", "open");
  const panel = page.getByTestId("editor-panel");
  const edge = page.getByTestId("editor-panel-edge");
  const drag = async (dx: number) => {
    const e = await box(edge);
    const x = e.x + e.width / 2;
    const y = e.y + e.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 3 });
    await page.mouse.move(x + dx, y, { steps: 3 });
    await page.mouse.up();
  };
  await drag(16);
  await expect(edge).toHaveAttribute("aria-valuenow", "264");
  await expect.poll(async () => Math.round(await width(panel))).toBe(264);
  // Within 8 px of 248 it glides home on release.
  await drag(-12);
  await expect(edge).toHaveAttribute("aria-valuenow", "248");
  await expect.poll(async () => Math.round(await width(panel))).toBe(248);
  await edge.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(edge).toHaveAttribute("aria-valuenow", "240");
  await page.keyboard.press("Home");
  await expect(edge).toHaveAttribute("aria-valuenow", "248");
  await drag(40);
  await expect(edge).toHaveAttribute("aria-valuenow", "288");
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("editor-panel-edge")).toHaveAttribute("aria-valuenow", "288");
});

test("PN-10x: no Decisions panel and no Comments panel on the rail; ⌘6 opens nothing", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("rail-comments")).toHaveCount(0);
  await expect(page.getByTestId("rail-decisions")).toHaveCount(0);
  await expect(page.getByTestId("editor-rail").getByRole("button")).toHaveCount(5);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+6");
  await page.waitForTimeout(400);
  const side = page.getByTestId("editor-side");
  await expect(side).not.toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("editor-panel")).toHaveCount(0);
  await expect(page.getByTestId("decisions-list")).toHaveCount(0);
});

// ---- P4 part 2: Layers, the filter marker, axe ----

/** Ctrl-click (select an element) on the first status pill in the Invoices frame (s2). */
async function selectPill(page: Page) {
  const frame = page.locator('[data-frame="s2"] iframe.ed-app');
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const pill = frame.contentFrame().locator(".pill").first();
  await expect(pill).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    // A selection's bar (V3-02: below it when it sits on the table's header) can cover the pill: clear it first, as
    // editor-overlay does, so the press reaches the cell.
    if (await page.getByTestId("editor-selbar").isVisible()) {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("editor-selbar")).toBeHidden();
    }
    // The pill's box on the page, through the frame's scale (Playwright maps the iframe's transform itself).
    const b = (await pill.boundingBox())!;
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.move(at.x + 1, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Control");
    // A click measured while the camera still moved lands on a neighbour cell: measure and click again until it is the pill.
    await expect(page.getByTestId("layers-tree").locator('[role=treeitem][aria-selected="true"]')).toContainText(/StatusPill|span/, { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
}

test("T-LS-08: Layers follows the canvas: the selected pill's path is open and selected; ← folds a node and the rows below move up", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+3");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-panel", "layers");
  // Zoomed in on Invoices, so its frame is live: select it from its header and ⇧2 to it (V3-02: a double-click on the
  // header renames the screen now). The inspector it opens has made its room before the pill is pressed.
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await page.keyboard.press("Shift+Digit2");
  // The camera's flight to it settles before the pill is measured (V3-02's camera spring runs longer than a fixed wait).
  let last = "";
  await expect(async () => {
    const b = JSON.stringify(await page.locator('[data-frame="s2"]').boundingBox());
    const same = b === last;
    last = b;
    expect(same).toBe(true);
  }).toPass({ timeout: 10_000, intervals: [150] });
  // The canvas is the camera's: nothing scrolls it natively (#1089: a click on a frame's header, then Layers' row
  // reveal, scrolled the overflow box by 106 px, so the frames were drawn left of the overlay's hit boxes and a
  // Ctrl-press on the Status pill selected the Due cell beside it).
  const scrolls = async () =>
    page.evaluate(() =>
      [".ed", ".ed-canvas"].map((s) => {
        const el = document.querySelector(s)!;
        return [el.scrollLeft, el.scrollTop];
      }),
    );
  expect(await scrolls()).toEqual([
    [0, 0],
    [0, 0],
  ]);
  expect(
    await page.evaluate(() => {
      const el = document.querySelector(".ed-canvas")!;
      el.scrollLeft = 50;
      el.scrollTop = 50;
      return [el.scrollLeft, el.scrollTop];
    }),
  ).toEqual([0, 0]);
  await selectPill(page);
  expect(await scrolls()).toEqual([
    [0, 0],
    [0, 0],
  ]);
  const tree = page.getByTestId("layers-tree");
  const sel = tree.locator('[role=treeitem][aria-selected="true"]');
  await expect(sel).toContainText(/StatusPill|span/);
  // MO-LS-8: the selected row is in view inside the tree's own scroller.
  await expect(sel).toBeInViewport();
  // One highlight in the tree too (M7).
  await expect(tree.locator('[data-glide="list-hover"]')).toHaveCount(1);
  // Fold the selected row's parent: every row below it moves up.
  const level = Number(await sel.getAttribute("aria-level"));
  const parent = tree.locator(`[role=treeitem][aria-level="${level - 1}"][aria-expanded="true"]`).last();
  await expect(parent).toBeVisible();
  const rows = tree.locator("[role=treeitem]");
  const n = await rows.count();
  // Where each row sits in the tree's content (layout, so a list that scrolls when it gets shorter doesn't blur it).
  const ys = async () => await rows.evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.nodeId, (e as HTMLElement).offsetTop] as const));
  const before = new Map(await ys());
  const id = await parent.getAttribute("data-node-id");
  await parent.focus();
  await page.keyboard.press("ArrowLeft");
  // MO-LS-7: the rows below FLIP up on the glide spring (a transform animation, its easing a linear() spring).
  const flips = await rows.evaluateAll((els) => els.flatMap((e) => e.getAnimations().map((a) => String((a.effect as KeyframeEffect).getTiming().easing))));
  expect(flips.length).toBeGreaterThan(0);
  for (const e of flips) expect(e.startsWith("linear(")).toBe(true);
  await expect(tree.locator(`[role=treeitem][data-node-id="${id}"]`)).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await rows.count()) < n).toBe(true);
  await expect(async () => {
    const after = await ys();
    const idx = after.findIndex(([k]) => k === id);
    const below = after.slice(idx + 1).filter(([k]) => before.has(k!));
    expect(below.length).toBeGreaterThan(0);
    for (const [k, y] of below) expect(y).toBeLessThan(before.get(k!)!);
  }).toPass({ timeout: 3000 });
});

test("MO-LS-15: a filter row has one ink marker that glides to the pressed filter", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  const filters = page.getByTestId("editor-panel").locator(".v-filters").first();
  const marker = filters.locator('[data-glide="filter"]');
  await expect(marker).toHaveCount(1);
  const drafts = page.getByTestId("screens-filter-drafts");
  await drafts.click();
  await expect(drafts).toHaveAttribute("aria-pressed", "true");
  await expect(async () => {
    const m = await box(marker);
    const b = await box(drafts);
    expect(Math.abs(m.x - b.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.y - b.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.width - b.width)).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 3000 });
  // The pressed filter's own fill is the marker's: the button itself stays transparent.
  const bg = await drafts.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(bg);
});

// T-LS-13 (axe): the rail, then each of the five open panels, one test apiece. One axe pass over the side island takes
// 2.5 to 7 s under a 4x CPU throttle (injecting axe, its partial run, the finishing page), so running them all in one test ran past
// the 30 s test timeout every time on the e2e-stress runner (#1699); each test now runs one or two passes.
async function axeSide(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).include('[data-testid="editor-side"]').analyze();
  expect(
    r.violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(" ")).join(", ")}`),
    what,
  ).toEqual([]);
}

test("T-LS-13 (axe): the rail has no violations", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await axeSide(page, "rail");
});

for (const [k, name] of [
  [1, "Screens"],
  [2, "Flows"],
  [3, "Layers"],
  [4, "Library"],
  [5, "Checks"],
] as const) {
  test(`T-LS-13 (axe): the open ${name} panel (⌘${k}) has no violations`, async ({ page }) => {
    await open(page);
    await page.mouse.click(720, 880);
    await page.keyboard.press(`ControlOrMeta+${k}`);
    await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
    await page.waitForTimeout(500);
    await axeSide(page, `panel ${k}`);
  });
}

// ---- P4 part 3: Checks Fix, the panels' states ----

/** "Checks, 4 issues" → 4 (V3-06 › Keys: the rail button names its count). */
const issues = async (page: Page) => {
  const m = /, (\d+) issues?$/.exec((await page.getByTestId("rail-checks").getAttribute("aria-label")) ?? "");
  return m ? Number(m[1]) : 0;
};

/** The rail's count once every screen's background audit has reported: it grows as each read lands (up to 3 s each). */
const settledIssues = async (page: Page) => {
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 80; i++) {
    const now = await issues(page);
    stable = now > 0 && now === last ? stable + 1 : 0;
    last = now;
    if (stable >= 10) return now; // 5 s with no new finding: longer than one frame's read can take (ASK_MS 3 s)
    await page.waitForTimeout(500);
  }
  return last;
};

/**
 * How many screens on the canvas render `selector` with `prop` computed to `value`, read from each frame's live page.
 * Only frames with a live page count: the rail reads those and no others (backgroundChecks.ts).
 */
const screensRendering = async (page: Page, selector: string, prop: string, value: string) => {
  let n = 0;
  for (const el of await page.locator("[data-frame] iframe.ed-app[data-loaded]").elementHandles()) {
    const doc = await el.contentFrame();
    if (!doc) continue;
    const has = await doc
      .evaluate(([s, p, v]) => Array.from(document.querySelectorAll(s)).some((e) => getComputedStyle(e).getPropertyValue(p) === v), [
        selector,
        prop,
        value,
      ] as const)
      .catch(() => false);
    if (has) n++;
  }
  return n;
};

test("T-LS-10: Checks › Fix on the first fixable row: the row leaves the list and the rail's count drops by one", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  // The screen's page is read live: pick Dashboard from Screens (the camera flies to it), then Checks.
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await page.getByRole("listbox", { name: "Screens" }).getByRole("option").filter({ hasText: "/dashboard" }).click();
  await expect(page.locator('[data-frame="s1"]')).toHaveAttribute("data-selected", "");
  await expect(page.locator('[data-frame="s1"] iframe.ed-app')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await page.keyboard.press("ControlOrMeta+5");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-panel", "checks");
  const list = page.getByTestId("checks-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  const fixable = list.getByTestId("checks-row").filter({ has: page.getByTestId("checks-fix") });
  await expect(fixable.first()).toBeVisible({ timeout: 30_000 });
  const before = await settledIssues(page);
  expect(before, "the rail counts the screens' findings once they have all reported").toBeGreaterThan(0);
  const row = fixable.first();
  const what = (await row.locator(".t").textContent()) ?? "";
  // The first fixable row is the seeded gap (beforeAll). PageHeader is one component that several screens render, so
  // Fix writes it once and that clears the finding on every screen that renders it. The rail counts a finding the
  // screens share once (#1225; the board: "4 issues" to "3 issues"), so it loses one.
  expect(what, "the first fixable row is the seeded 13px gap in PageHeader").toMatch(/^13px gap on PageHeader/);
  const shares = await screensRendering(page, ".page-header", "column-gap", "13px");
  expect(shares, "Dashboard renders PageHeader, so at least its own screen shares the finding").toBeGreaterThan(0);
  test.info().annotations.push({
    type: "T-LS-10",
    description: `before ${before}, shared by ${shares} screens`,
  });
  // MO-LS-12 holds the check for only 420 ms (300 ms, then a 120 ms exit): on a busy runner the first poll after the
  // click can land after the row has left (#1147: no row at the 2 s check, the panel already saying "Used --space-3").
  // Record the row's states in the page from before the click (listed, fixed: its check, leaving, gone), each with
  // its page time, and the Fix click's page time, so "at once" is measured in the page, not by a test-side poll.
  type FixLog = { states: { s: string; at: number }[]; clickAt: number | null };
  await list.evaluate((el, t) => {
    const log: FixLog = { states: [], clickAt: null };
    (window as unknown as { __fixLog: FixLog }).__fixLog = log;
    const read = () => {
      const r = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="checks-row"]')).find((x) => x.querySelector(".t")?.textContent === t);
      const s = !r ? "gone" : r.hasAttribute("data-leaving") ? "leaving" : r.hasAttribute("data-fixed") ? "fixed" : "listed";
      if (log.states[log.states.length - 1]?.s !== s) log.states.push({ s, at: performance.now() });
    };
    read();
    el.addEventListener(
      "click",
      (e) => {
        if (log.clickAt === null && (e.target as Element).closest?.('[data-testid="checks-fix"]')) log.clickAt = performance.now();
      },
      true,
    );
    new MutationObserver(read).observe(el, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-fixed", "data-leaving"],
    });
  }, what);
  await row.getByTestId("checks-fix").click();
  // MO-LS-12: the row's dot becomes a check at once (data-fixed), then the row leaves.
  await expect(list.getByTestId("checks-row").filter({ hasText: what })).toHaveCount(0, { timeout: 30_000 });
  const fixLog = await page.evaluate(() => (window as unknown as { __fixLog: FixLog }).__fixLog);
  const seen = fixLog.states.map((x) => x.s);
  const trail = seen.join(" → ");
  expect(seen[0], `the row was listed before the click (${trail})`).toBe("listed");
  const fixedAt = seen.indexOf("fixed");
  const ms = Math.round((fixLog.states[fixedAt]?.at ?? Number.NaN) - (fixLog.clickAt ?? Number.NaN));
  test.info().annotations.push({
    type: "T-LS-10 check",
    description: `${trail}; check ${ms} ms after the click`,
  });
  expect(fixedAt, `its check shows (${trail})`).toBeGreaterThan(0);
  expect(fixedAt, `its check shows before it leaves (${trail})`).toBeLessThan(seen.lastIndexOf("gone"));
  expect(fixLog.clickAt, "the Fix click reached the list").not.toBeNull();
  // At once: the check is drawn within its 300 ms hold of the click (fix() runs in the click handler).
  expect(ms, `the check shows at once (${trail})`).toBeLessThan(300);
  // Fix clears the finding on every screen at once (clearChecks), and the rail counts a finding several screens share
  // once, so the count drops by one; a later sweep that still found it would put it back.
  await expect.poll(() => issues(page), { timeout: 60_000 }).toBe(before - 1);
  // With nothing left the button is plain "Checks" (Ledgerly's only other finding was a false auto margin, #1464).
  await expect(page.getByTestId("rail-checks")).toHaveAttribute("aria-label", before - 1 ? new RegExp(`, ${before - 1} issues?$`) : "Checks");
});

test("T-LS-11: states: loading shows 5 skeleton rows, empty says Add a screen, an error says Try again and refetches", async ({ page }) => {
  // Three page loads (loading, empty, error), each allowed 30 s for its panel: the default 30 s for the whole test ran
  // out under 4 local workers (#1803).
  test.setTimeout(120_000);
  // Loading: the screens never arrive.
  let hang = true;
  await page.route("**/api/workspace", async (route) => {
    if (route.request().method() !== "GET" || !hang) return route.fallback();
    await new Promise(() => undefined);
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      // The open panel survives a reload (Rail.tsx, `inspa:open-panel`; editor-panels.spec.ts pins that). This test is
      // about the panel's states, so every load starts closed and the rail click always opens it: with the key kept,
      // the click after a reload raced the restore and closed the panel the restore had just opened (#1699).
      localStorage.removeItem("inspa:open-panel");
    } catch {
      // Storage blocked: the defaults hold.
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await page.getByTestId("rail-screens").click();
  await expect(page.getByTestId("rail-screens")).toHaveAttribute("aria-pressed", "true");
  const loading = page.getByTestId("screens-loading");
  await expect(loading).toBeVisible({ timeout: 30_000 });
  await expect(loading.locator(".v-li--skel")).toHaveCount(5);
  // MO-LS-13: a band moves across each skeleton row (a transform on a pseudo-element), rows offset 120 ms.
  const bands = await loading.locator(".v-li--skel").evaluateAll((rows) =>
    rows.map((r) => {
      const cs = getComputedStyle(r, "::after");
      return {
        name: cs.animationName,
        dur: cs.animationDuration,
        delay: cs.animationDelay,
      };
    }),
  );
  expect(bands.every((b) => b.name !== "none" && b.dur === "1.8s")).toBe(true);
  expect(bands.map((b) => b.delay)).toEqual(["0s", "0.12s", "0.24s", "0.36s", "0.48s"]);

  // Empty: no screens.
  hang = false;
  await page.unroute("**/api/workspace");
  await page.route("**/api/workspace", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ schemaVersion: 2, screens: [] }),
        })
      : route.fallback(),
  );
  await page.reload();
  // The init script cleared the restored panel, so the reload comes up closed and the click opens Screens.
  await page.getByTestId("rail-screens").click();
  await expect(page.getByTestId("rail-screens")).toHaveAttribute("aria-pressed", "true");
  const empty = page.getByTestId("screens-empty");
  await expect(empty).toBeVisible({ timeout: 30_000 });
  await expect(empty.getByRole("button", { name: "Add a screen" })).toBeVisible();
  await expect(empty).toContainText("inspa adds a screen for each route it finds");

  // Error: the library's endpoint fails; Try again asks again.
  await page.unroute("**/api/workspace");
  let fail = true;
  await page.route("**/api/components", (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: "src/components/index.ts has a syntax error on line 12",
          }),
        })
      : route.fallback(),
  );
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, {
    timeout: 30_000,
  });
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+4");
  const error = page.getByTestId("panel-error");
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error).toContainText("Couldn't read your components");
  await expect(error).toContainText("syntax error on line 12");
  fail = false;
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("panel-error")).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("library-components").or(page.getByTestId("library-empty"))).toBeVisible({ timeout: 30_000 });
});

test("MO-LS-16: a Screens row's click flies to its frame and the frame's ring pulses once (scale 1 → 1.01 → 1)", async ({ page }) => {
  await open(page);
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  const frame = page.locator('[data-frame="s3"]');
  // Watch data-pulse and its 220 ms CSS animation in the page so fast/busy runs don't finish between CDP roundtrips.
  const observed = page.evaluate(
    () =>
      new Promise<{ pulsed: boolean; ring: Array<[string, string]> }>((resolve) => {
        const el = document.querySelector<HTMLElement>('[data-frame="s3"]');
        if (!el) return resolve({ pulsed: false, ring: [] });
        let pulsed = el.hasAttribute("data-pulse");
        let ring: Array<[string, string]> = [];
        const readRing = () => {
          const a = el.getAnimations({ subtree: true }).find((x) => (x as CSSAnimation).animationName === "ed-ring-pulse");
          const k = (a?.effect as KeyframeEffect | undefined)?.getKeyframes() ?? [];
          if (k.length) ring = k.map((f) => [String(f.opacity), String(f.transform)]);
        };
        if (pulsed) readRing();
        const obs = new MutationObserver(() => {
          if (el.hasAttribute("data-pulse")) {
            pulsed = true;
            readRing();
          }
        });
        obs.observe(el, {
          attributes: true,
          attributeFilter: ["data-pulse"],
        });
        el.addEventListener(
          "animationstart",
          (ev) => {
            if ((ev as AnimationEvent).animationName === "ed-ring-pulse") {
              readRing();
              obs.disconnect();
              resolve({
                pulsed: pulsed || el.hasAttribute("data-pulse"),
                ring,
              });
            }
          },
          { once: true },
        );
        setTimeout(() => {
          obs.disconnect();
          resolve({ pulsed, ring });
        }, 5000);
      }),
  );
  await page.getByTestId("screens-list").getByTestId("screens-row").filter({ hasText: "/customers" }).click();
  await expect(frame).toHaveAttribute("data-selected", "");
  const { pulsed, ring } = await observed;
  expect(pulsed).toBe(true);
  expect(ring).toEqual([
    ["0.5", "scale(1)"],
    ["1", "scale(1.01)"],
    ["1", "scale(1)"],
  ]);
  // Once: it ends, and the selected frame keeps its own ring.
  await expect(frame).not.toHaveAttribute("data-pulse", "", { timeout: 3000 });
});

// ---- P4 part 4: Library drag (these write to the demo copy, so they run last) ----

/** Zoom in on Invoices (s2) so its page is live, and wait for the camera to settle. */
async function liveInvoices(page: Page) {
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  // Wait for the ⇧2 flight to land, watched inside the page: the world layer says `moving`, then `still` (V3-02 ›
  // DOM contract). Polling the frame's boundingBox from here gave one or two samples in 10 s on a loaded runner (each
  // read took seconds), and the key itself can land seconds late, so a quiet box before it moved passed too (#1147).
  await page.evaluate(() => {
    const w = document.querySelector<HTMLElement>("[data-world]");
    const seen: string[] = [];
    (window as unknown as { __lsWorldStates: string[] }).__lsWorldStates = seen;
    if (!w) return;
    new MutationObserver(() => seen.push(w.dataset.state ?? "")).observe(w, {
      attributes: true,
      attributeFilter: ["data-state"],
    });
  });
  await page.keyboard.press("Shift+Digit2");
  await page.waitForFunction(
    () => {
      const seen = (window as unknown as { __lsWorldStates: string[] }).__lsWorldStates;
      const w = document.querySelector<HTMLElement>("[data-world]");
      return seen.includes("moving") && w?.dataset.state === "still";
    },
    undefined,
    { timeout: 30_000 },
  );
  await expect(page.locator('[data-frame="s2"] iframe.ed-app')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
}

/** The x scale of an element's computed transform (1 for none). */
const scaleOf = (l: Locator) =>
  l.evaluate((el) => {
    const t = getComputedStyle(el).transform;
    return t === "none" ? 1 : new DOMMatrixReadOnly(t).a;
  });

test("T-LS-09: Library: a card drags out as a lifted ghost (1.04); Esc puts it back; a drop on Invoices inserts it and selects it", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await page.mouse.click(720, 880);
  await liveInvoices(page);
  await page.keyboard.press("ControlOrMeta+4");
  // The raw press below must land on the card. While the island is still `opening`, its clip-path (useSideMorph) has
  // not revealed the panel to hit-testing yet, so a press at the card's spot falls through to the screen under it
  // (it selects App on /dashboard and no drag starts: #1147, main-e2e on a loaded runner). `open` is set when the
  // clip has finished and been let go.
  await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
  const card = page.getByTestId("editor-panel").locator('[data-testid="library-card"][data-name="Button"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  // The card is draggable once the host can insert components (`panels.insertComponent`); a drag before that does
  // nothing at all, so wait for it rather than for the card's first paint.
  await expect(card).toHaveAttribute("draggable", "true", { timeout: 30_000 });
  const frame = await box(page.locator('[data-frame="s2"]'));
  const c = await box(card);
  const ghost = page.getByTestId("library-ghost");

  // Esc during the drag: the ghost goes, the card comes back to full opacity, nothing is written.
  const diff = () => execFileSync("git", ["diff", "--stat"], { cwd: app, encoding: "utf8" });
  const before = diff();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width / 2 + 12, c.y + c.height / 2, {
    steps: 3,
  });
  await page.mouse.move(frame.x + frame.width / 2, frame.y + 60, { steps: 6 });
  await expect(ghost).toHaveCount(1);
  await expect.poll(() => scaleOf(ghost)).toBeCloseTo(1.04, 3);
  await expect.poll(() => card.evaluate((el) => Number(getComputedStyle(el).opacity))).toBeCloseTo(0.4, 2);
  await page.keyboard.press("Escape");
  await expect(ghost).toHaveCount(0, { timeout: 3000 });
  await expect.poll(() => card.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  await page.mouse.up();
  expect(diff()).toBe(before);

  // A drop near the top of the Invoices page (its header): the element is written and the overlay selects it.
  await card.dragTo(page.locator('[data-frame="s2"]'), {
    targetPosition: { x: frame.width / 2, y: 40 },
  });
  await expect.poll(diff, { timeout: 30_000 }).not.toBe(before);
  expect(execFileSync("git", ["diff"], { cwd: app, encoding: "utf8" })).toContain("<Button");
  await expect(page.getByTestId("editor-selbar-tag").first()).toContainText("Button", { timeout: 30_000 });
});

test("V3-06 Keys: Enter on a Library card places it with the keyboard: arrows pick the slot, Esc cancels, Enter drops and says where", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await page.mouse.click(720, 880);
  await liveInvoices(page);
  await page.keyboard.press("ControlOrMeta+4");
  const card = page.getByTestId("editor-panel").locator('[data-testid="library-card"][data-name="Button"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  const placing = page.getByTestId("library-placing");
  const slot = page.getByTestId("library-slot");
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(placing).toBeVisible({ timeout: 10_000 });
  await expect(placing).toHaveAttribute("data-slot", "0");
  await expect(slot).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(placing).toHaveAttribute("data-slot", "1");
  await page.keyboard.press("Escape");
  await expect(placing).toHaveCount(0);
  await expect(slot).toHaveCount(0);

  await card.focus();
  await page.keyboard.press("Enter");
  await expect(placing).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Enter");
  await expect(placing).toHaveCount(0);
  await expect(page.getByTestId("library-note")).toHaveText(/^Button placed in \S+/, { timeout: 30_000 });
});

test("T-LS-13 (visuals): five panels, the five-button rail after ⌘6, loading, empty, and error in light and dark (18 shots)", async ({ page }, info) => {
  test.setTimeout(180_000);
  const dir = process.env.INSPA_POLISH_DIR;
  let count = 0;
  const snap = async (name: string) => {
    const buf = await page.getByTestId("editor-side").screenshot({
      path: dir ? join(dir, `${name}.png`) : info.outputPath(`${name}.png`),
    });
    expect(buf.byteLength, name).toBeGreaterThan(1000);
    count++;
  };

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    await page.mouse.click(720, 880);

    // 1-5: each of the five panels open
    for (const [k, name] of [
      [1, "screens"],
      [2, "flows"],
      [3, "layers"],
      [4, "library"],
      [5, "checks"],
    ] as const) {
      await page.keyboard.press(`ControlOrMeta+${k}`);
      await expect(page.getByTestId("editor-side")).toHaveAttribute("data-state", "open");
      await expect(page.getByTestId("editor-side")).toHaveAttribute("data-panel", name);
      await page.waitForTimeout(350);
      await snap(`p4-${scheme}-${k}-${name}`);
    }

    // 6: the rail alone, five buttons, after ⌘5 closes Checks and ⌘6 opens nothing (PN-10x: no Decisions panel)
    await page.keyboard.press("ControlOrMeta+5");
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+6");
    await page.waitForTimeout(400);
    await expect(page.getByTestId("editor-panel")).toHaveCount(0);
    await expect(page.getByTestId("editor-rail").getByRole("button")).toHaveCount(5);
    await snap(`p4-${scheme}-6-rail-five`);

    // 7: loading state (hang /api/workspace)
    let hang = true;
    await page.route("**/api/workspace", async (route) => {
      if (route.request().method() !== "GET" || !hang) return route.fallback();
      await new Promise(() => undefined);
    });
    await page.goto(new URL("/", baseUrl).toString());
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("screens-loading")).toBeVisible({
      timeout: 30_000,
    });
    await snap(`p4-${scheme}-7-loading`);
    hang = false;
    await page.unroute("**/api/workspace");

    // 8: empty state ([] screens)
    await page.route("**/api/workspace", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ schemaVersion: 2, screens: [] }),
          })
        : route.fallback(),
    );
    await page.reload();
    await page.getByTestId("rail-screens").click();
    await expect(page.getByTestId("screens-empty")).toBeVisible({
      timeout: 30_000,
    });
    await snap(`p4-${scheme}-8-empty`);
    await page.unroute("**/api/workspace");

    // 9: error state (500 on /api/components)
    await page.route("**/api/components", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: "src/components/index.ts has a syntax error on line 12",
        }),
      }),
    );
    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, {
      timeout: 30_000,
    });
    await page.mouse.click(720, 880);
    await page.keyboard.press("ControlOrMeta+4");
    await expect(page.getByTestId("panel-error")).toBeVisible({
      timeout: 30_000,
    });
    await snap(`p4-${scheme}-9-error`);
    await page.unroute("**/api/components");
  }
  expect(count).toBe(18);
});

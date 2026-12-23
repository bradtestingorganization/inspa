// V3-05 Islands (master doc › Canvas screens › V3-05 Islands; #1089 P1): the top of the window holds exactly two
// islands. Left, who and where: the mark, the project, the app status, History. Right, how you look at it and who it
// goes to: zoom (with its menu and the minimap), people, Share, Create PR. The bottom-right navigator is gone.
// examples/ledgerly with the real daemon and the FakeAgent (INSPA_AGENT=fake); T-ISL-01/02 are unit tests
// (packages/editor/src/islands.test.ts) and T-ISL-13 is in e2e/v3-motion.spec.ts.
//
// Depth follows the file (#722): the demo copy is a git repo, so a draft file is shown by answering
// `/api/drafts/file` with no repo linked, and a repo file by answering it linked.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const RUN_REL = "src/billing/InvoiceTable.tsx";
// Terms › Words the app doesn't use (unless "I ship code" is on).
const GIT_WORDS = /branch|commit|push|pull request|session/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;

// In order, in one worker, on one inspa: only T-ISL-07 runs the agent (so the project is fresh until it lands, and the
// screenshots come before it), and T-ISL-09 restarts the app last.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-v3-islands-");
  seedWorkspace(app, WORKSPACE);
  hold = fakeHold(app);
  hold.release();
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page, o: { draft?: boolean; shipCode?: boolean; size?: { width: number; height: number } } = {}) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: !o.draft }) }),
  );
  await page.addInitScript((ship) => {
    try {
      // The first-run toast leaves on its own after 5 s; the islands' tests never wait for it.
      localStorage.setItem("inspa.editor.welcomed", "1");
      if (ship) localStorage.setItem("inspa.editor.shipCode", "1");
      else localStorage.removeItem("inspa.editor.shipCode");
    } catch {
      // Storage blocked: the defaults hold.
    }
  }, !!o.shipCode);
  await page.setViewportSize(o.size ?? { width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the islands show it.
  if (o.draft) await expect(page.getByTestId("editor-make-real")).toBeVisible({ timeout: 15_000 });
  else await expect(page.getByTestId("editor-handoff")).toBeVisible({ timeout: 15_000 });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, "has a box").not.toBeNull();
  return b!;
};

/** Every island showing in the top band (its box starts within 56 px of the top). */
function topIslands(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".ed .e-isl"))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && r.top < 56 && cs.visibility !== "hidden" && cs.display !== "none";
      })
      .map((el) => el.dataset.testid ?? el.className),
  );
}

test("T-ISL-03: exactly two islands across the top, 44 px tall, 12 px from the edges; zoom lives in the share island", async ({ page }) => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
  ]) {
    await open(page, { size });
    expect((await topIslands(page)).sort(), `${size.width}`).toEqual(["people-island", "project-island"]);
    await expect(page.getByTestId("editor-navigator")).toHaveCount(0);
    await expect(page.getByTestId("people-island").getByTestId("editor-zoom-pct")).toBeVisible();
    const left = await box(page.getByTestId("project-island"));
    const right = await box(page.getByTestId("people-island"));
    expect(left.height).toBe(44);
    expect(right.height).toBe(44);
    expect(left.x).toBe(12);
    expect(left.y).toBe(12);
    expect(right.y).toBe(12);
    expect(Math.round(size.width - (right.x + right.width))).toBe(12);
  }
});

test("T-ISL-04: the zoom menu opens from the zoom %, fits, ⌘0 sets 100%, M toggles the minimap, Esc gives focus back", async ({ page }) => {
  await open(page);
  const pct = page.getByTestId("editor-zoom-pct");
  await pct.click();
  const menu = page.getByTestId("editor-zoom-menu");
  await expect(menu).toHaveAttribute("data-state", "open");
  await expect(menu).toHaveAttribute("role", "menu");
  for (const id of ["editor-zoom-in", "editor-zoom-out", "editor-fit", "editor-minimap-toggle"]) await expect(menu.getByTestId(id), id).toBeVisible();
  // It opens under its button, right edges aligned (V3-05 › Menus).
  const b = await box(pct);
  const m = await box(menu);
  expect(Math.round(m.y - (b.y + b.height))).toBe(6);

  // Fit all: every frame inside the canvas's safe area, below the islands.
  await menu.getByTestId("editor-fit").click();
  await expect(menu).toHaveCount(0);
  await expect(async () => {
    for (const f of await page.getByTestId("editor-frame").all()) {
      const r = await box(f);
      expect(r.x).toBeGreaterThanOrEqual(12);
      expect(r.y).toBeGreaterThanOrEqual(56);
      expect(r.x + r.width).toBeLessThanOrEqual(1440 - 12);
      expect(r.y + r.height).toBeLessThanOrEqual(900 - 12);
    }
  }).toPass({ timeout: 5000 });

  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+0");
  await expect(pct).toHaveText("100%");

  await page.keyboard.press("m");
  await expect(page.getByTestId("editor-minimap")).toBeVisible();
  // The minimap card sits under the share island, 8 px below it, right edges aligned.
  const isl = await box(page.getByTestId("people-island"));
  const map = await box(page.getByTestId("editor-minimap"));
  expect(Math.round(map.y - (isl.y + isl.height))).toBe(8);
  expect(Math.round(map.x + map.width)).toBe(Math.round(isl.x + isl.width));
  await page.keyboard.press("m");
  await expect(page.getByTestId("editor-minimap")).toHaveCount(0);

  await pct.click();
  await expect(menu).toHaveAttribute("data-state", "open");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(pct).toBeFocused();
});

test("T-ISL-05: the project menu, and arrow keys glide its one highlight pill", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-project").click();
  const menu = page.getByTestId("project-menu");
  await expect(menu).toHaveAttribute("data-state", "open");
  await expect(menu).toHaveAttribute("role", "menu");
  await expect(page.getByTestId("editor-project")).toHaveAttribute("aria-expanded", "true");
  const rows = menu.getByRole("menuitem");
  await expect(rows).toHaveText([/^Home/, /^Open project…/, /^Copy link to this canvas/, /^Settings/, /^Hide chrome/]);
  const pill = menu.locator('[data-glide="menu-hover"]');
  await expect(pill).toHaveCount(1);
  // Focus starts on the first row; ArrowDown moves the pill to the next row's top.
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await expect(async () => {
    const p = await box(pill);
    const r = await box(rows.nth(1));
    expect(Math.abs(p.y - r.y)).toBeLessThan(0.5);
    expect(Math.abs(p.height - r.height)).toBeLessThan(0.5);
  }).toPass({ timeout: 3000 });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("editor-project")).toBeFocused();
});

/** The five islands ⌘\ hides: the top two, the side (rail), the inspector, the composer. */
const FIVE = ["project-island", "people-island", "editor-rail", "editor-inspector", "composer-wrap"];

async function selectFrame(page: Page) {
  await page.keyboard.press("e"); // the starting tool is Move
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await expect(page.getByTestId("editor-inspector")).not.toHaveAttribute("data-hidden", "");
}

test("T-ISL-06: ⌘\\ hides every island (data-hidden, inert), shows the hint, and ⌘\\ again restores all five", async ({ page }) => {
  await open(page);
  await selectFrame(page);
  for (const id of FIVE) await expect(page.getByTestId(id), id).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const id of FIVE) {
    const el = page.getByTestId(id);
    await expect(el, id).toHaveAttribute("data-hidden", "");
    expect(await el.evaluate((n) => (n as HTMLElement).inert), id).toBe(true);
  }
  for (const id of ["project-island", "people-island"]) await expect(page.getByTestId(id)).toHaveAttribute("data-state", "closed");
  const hint = page.getByTestId("chrome-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("Chrome hidden");
  await expect(hint).toContainText(/(⌘|Ctrl\+)\\/);
  // The hint is gone after 2 s.
  await expect(hint).toHaveCount(0, { timeout: 4000 });
  await page.keyboard.press("ControlOrMeta+Backslash");
  for (const id of FIVE) {
    const el = page.getByTestId(id);
    await expect(el, id).not.toHaveAttribute("data-hidden", "");
    await expect(el, id).toBeVisible();
    expect(await el.evaluate((n) => (n as HTMLElement).inert), id).toBe(false);
  }
  for (const id of ["project-island", "people-island"]) await expect(page.getByTestId(id)).toHaveAttribute("data-state", "open");
});

/** Every frame's box on screen, rounded to the px, left to right. */
function frameBoxes(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-frame]"))
      .map((el) => el.getBoundingClientRect())
      .map((r) => ({ left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) }))
      .sort((a, b) => a.left - b.left),
  );
}

/** The canvas's camera at rest: the world layer stops moving (no flight or spring). */
async function cameraAtRest(page: Page) {
  await expect.poll(() => page.evaluate(() => document.querySelector(".ed .ed-canvas")?.hasAttribute("data-flying") ?? false)).toBe(false);
  let prev = "";
  await expect
    .poll(async () => {
      const now = JSON.stringify(await frameBoxes(page));
      const still = now === prev;
      prev = now;
      return still;
    })
    .toBe(true);
}
/** ⌘\ twice, `cycles` times: the frames never move, hidden or shown again. */
/** ⌘\\ twice, `cycles` times: the frames never move, hidden or shown again. */
async function hideShowKeepsCamera(page: Page, cycles = 2) {
  const before = await frameBoxes(page);
  for (let i = 1; i <= cycles; i++) {
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(page.getByTestId("editor-chrome-default")).toHaveAttribute("data-hidden", "");
    await cameraAtRest(page);
    expect(await frameBoxes(page), `hidden, cycle ${i}`).toEqual(before);
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(page.getByTestId("editor-chrome-default")).not.toHaveAttribute("data-hidden", "");
    await expect(page.getByTestId("editor-rail")).toBeVisible();
    await cameraAtRest(page);
    expect(await frameBoxes(page), `shown again, cycle ${i}`).toEqual(before);
  }
  return before;
}

// #1226 (V3-05 MO-ISL-2/3: the islands "come back the way they left"; V3-02: nothing in the chrome covers a frame after
// fit). ⌘\\ is not a panel opening (MO-CV-3), so it never moves the camera: showing the chrome used to pan every frame
// by half the rail's width (28 px), and the next hide glided it back, whenever some frame was cut by the window's edge.
test("T-ISL-06: ⌘\\ hiding and showing the chrome never moves the camera; a fit stays fitted", async ({ page }) => {
  await open(page);
  const vw = page.viewportSize()!.width;
  // Fit all: every frame whole, and still whole and in place after each cycle.
  await page.keyboard.press("Shift+Digit1");
  await cameraAtRest(page);
  for (const f of await hideShowKeepsCamera(page)) expect(f.right, "the fit is inside the window").toBeLessThanOrEqual(vw);
  // 100%: the frames run past the window's edges.
  await page.keyboard.press("ControlOrMeta+Digit0");
  await cameraAtRest(page);
  await hideShowKeepsCamera(page);
  // A frame selected (the inspector open in the right slot), at 100%: /invoices, whose header is on screen.
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 24, y: 10 } });
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
  await cameraAtRest(page);
  await hideShowKeepsCamera(page);
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("T-ISL-06: under reduced motion the islands' hide and show are opacity only, at most 120 ms", async ({ page }) => {
    await open(page);
    const watch = () =>
      page.evaluate(
        () =>
          new Promise<{ props: string[]; longest: number }>((resolve) => {
            const props = new Set<string>();
            let longest = 0;
            const t0 = performance.now();
            const tick = () => {
              for (const id of ["project-island", "people-island"]) {
                const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                for (const a of el?.getAnimations({ subtree: true }) ?? []) {
                  const eff = a.effect as KeyframeEffect | null;
                  if (a instanceof CSSTransition) props.add(a.transitionProperty);
                  for (const k of eff?.getKeyframes() ?? [])
                    for (const p of Object.keys(k)) if (!["offset", "easing", "composite", "computedOffset"].includes(p)) props.add(p);
                  longest = Math.max(longest, Number(eff?.getTiming().duration ?? 0) + Number(eff?.getTiming().delay ?? 0));
                }
              }
              if (performance.now() - t0 < 400) requestAnimationFrame(tick);
              else resolve({ props: [...props], longest });
            };
            requestAnimationFrame(tick);
          }),
      );
    const hiding = watch();
    await page.keyboard.press("ControlOrMeta+Backslash");
    const hid = await hiding;
    const showing = watch();
    await page.keyboard.press("ControlOrMeta+Backslash");
    const shown = await showing;
    for (const r of [hid, shown]) {
      expect(r.props.filter((p) => p !== "opacity" && p !== "visibility")).toEqual([]);
      expect(r.longest).toBeLessThanOrEqual(120);
    }
    await expect(page.getByTestId("project-island")).toHaveAttribute("data-state", "open");
  });
});

async function selectStatusHeader(page: Page) {
  const frame = page.locator('[data-frame="s2"] iframe.ed-app');
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const th = frame.contentFrame().locator("th", { hasText: "Status" }).first();
  await expect(th).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    const f = await frame.evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await th.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
    const at = { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.move(at.x + 1, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Control");
    await expect(page.getByTestId("editor-inspector")).not.toHaveAttribute("data-hidden", "", { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
}

async function sendOnStatus(page: Page, prompt: string) {
  const lines = readFileSync(join(designDir(app), RUN_REL), "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
  expect(at).toBeGreaterThan(0);
  const selection = { src: `${RUN_REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" };
  await page.evaluate(([prompt, selection]) => window.dispatchEvent(new CustomEvent("inspa:prompt", { detail: { prompt, selection } })), [
    prompt,
    selection,
  ] as const);
}

/** The computed colour of a token, through a probe element. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = `var(${t})`;
    document.querySelector(".ed")!.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, token);

async function runAndLand(page: Page) {
  test.setTimeout(180_000);
  hold!.hold();
  try {
    await open(page);
    // A fresh project: History shows the clock only (no "0"); Create PR is muted and says why.
    await expect(page.getByTestId("editor-steps-count")).toHaveCount(0);
    const send = page.getByTestId("editor-handoff");
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await expect(send).toHaveAttribute("data-tip", /Nothing to send yet/);
    await send.hover();
    await expect(page.locator(".ed-tip, [role=tooltip]").filter({ hasText: "Nothing to send yet" })).toBeVisible();
    await page.mouse.move(720, 600);

    await selectStatusHeader(page);
    await sendOnStatus(page, "Mark winds");
    // The run is held (the fake agent waits on the hold file): the mark winds for as long as it is live.
    const mark = page.getByTestId("editor-mark");
    await expect(mark).toHaveAttribute("data-working", "", { timeout: 20_000 });
    await expect(mark).toHaveAccessibleName(/an agent is working/);
    const names = await mark.evaluate((n) => n.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName));
    expect(names).toContain("v3-wind");
  } finally {
    hold!.release();
  }
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  // It stops at the end of its current turn (at most 2.4 s), never mid-turn.
  await expect(page.getByTestId("editor-mark")).not.toHaveAttribute("data-working", "", { timeout: 4000 });
  const count = page.getByTestId("editor-steps-count");
  await expect(count).toHaveText("1", { timeout: 15_000 });
  await expect(count).toHaveAttribute("data-tick", "");

  const send = page.getByTestId("editor-handoff");
  await expect(send).toHaveAttribute("aria-disabled", "false", { timeout: 15_000 });
  await expect(send).toHaveAttribute("data-count", "1");
  await expect(send.getByTestId("editor-handoff-count")).toHaveText("1");
  const ink = await tokenColor(page, "--ink");
  await expect.poll(() => send.evaluate((n) => getComputedStyle(n).backgroundColor), { timeout: 3000 }).toBe(ink);
}

test("T-ISL-10: a draft file has no app status and no Create PR, but Make it real; no git words in either island", async ({ page }) => {
  await open(page, { draft: true });
  await expect(page.getByTestId("editor-app-state")).toHaveCount(0);
  await expect(page.getByTestId("editor-handoff")).toHaveCount(0);
  await expect(page.getByTestId("editor-make-real")).toHaveText(/Make it real/);
  await expect(page.getByTestId("editor-draft-chip")).toHaveText("Draft");
  await expect(page.getByTestId("editor-session")).toHaveCount(0);
  for (const id of ["project-island", "people-island"]) {
    const text = await page
      .getByTestId(id)
      .evaluate((n) => [n.textContent, ...Array.from(n.querySelectorAll("[aria-label]")).map((e) => e.getAttribute("aria-label"))].join(" "));
    expect(text, id).not.toMatch(GIT_WORDS);
  }
  // A repo file without "I ship code" has no git words either; with it, the branch chip appears.
  await open(page);
  await expect(page.getByTestId("editor-session")).toHaveCount(0);
  for (const id of ["project-island", "people-island"]) {
    const text = await page
      .getByTestId(id)
      .evaluate((n) => [n.textContent, ...Array.from(n.querySelectorAll("[aria-label]")).map((e) => e.getAttribute("aria-label"))].join(" "));
    expect(text, id).not.toMatch(GIT_WORDS);
  }
  await open(page, { shipCode: true });
  await expect(page.getByTestId("editor-session")).toBeVisible();
});

// The baselines are what GitHub's ubuntu runner renders, and CI is the judge (main-e2e passes these on the first try).
// Some cloud agent containers draw the project island 1 px wider (261 × 44 against 260 × 44) with the same Chromium
// and the same bundled fonts: their text rasterises differently. Never regenerate the baselines there; take them
// from a CI run's actual images (#1089).
test.describe("visuals", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`T-ISL-11: the islands at rest, with the zoom menu and with the project menu (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await open(page);
      // What moves on its own is masked: the live dot, the mark, the zoom figure (it follows the camera fit).
      const mask = [page.getByTestId("editor-mark"), page.getByTestId("editor-zoom-pct"), page.locator(".ed-dot")];
      const left = page.getByTestId("project-island");
      const right = page.getByTestId("people-island");
      await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
      await page.evaluate(() => document.fonts.ready);
      await expect(left).toHaveScreenshot(`project-island-${scheme}.png`, { mask, animations: "disabled", maxDiffPixelRatio: 0.01 });
      await expect(right).toHaveScreenshot(`people-island-${scheme}.png`, { mask, animations: "disabled", maxDiffPixelRatio: 0.01 });
      await page.getByTestId("editor-zoom-pct").click();
      await expect(page.getByTestId("editor-zoom-menu")).toHaveAttribute("data-state", "open");
      await expect(page.getByTestId("editor-zoom-menu")).toHaveScreenshot(`zoom-menu-${scheme}.png`, { animations: "disabled", maxDiffPixelRatio: 0.01 });
      await page.keyboard.press("Escape");
      await page.getByTestId("editor-project").click();
      await expect(page.getByTestId("project-menu")).toHaveAttribute("data-state", "open");
      await expect(page.getByTestId("project-menu")).toHaveScreenshot(`project-menu-${scheme}.png`, { animations: "disabled", maxDiffPixelRatio: 0.01 });
    });
  }
});

test("T-ISL-12: axe finds nothing on both islands and both menus; every icon-only button has a name", async ({ page }) => {
  await open(page);
  const check = async (selector: string) => {
    const r = await new AxeBuilder({ page }).include(selector).analyze();
    expect(
      r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
      selector,
    ).toEqual([]);
  };
  await check('[data-testid="project-island"]');
  await check('[data-testid="people-island"]');
  await page.getByTestId("editor-zoom-pct").click();
  await expect(page.getByTestId("editor-zoom-menu")).toHaveAttribute("data-state", "open");
  await check('[data-testid="editor-zoom-menu"]');
  await page.keyboard.press("Escape");
  await page.getByTestId("editor-project").click();
  await expect(page.getByTestId("project-menu")).toHaveAttribute("data-state", "open");
  await check('[data-testid="project-menu"]');
  await page.keyboard.press("Escape");
  const unnamed = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="project-island"] button, [data-testid="people-island"] button'))
      .filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label"))
      .map((b) => b.dataset.testid ?? b.className),
  );
  expect(unnamed).toEqual([]);
});

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });
  test("T-ISL-07, T-ISL-08: the mark winds while a run works; it lands, History counts 1 and Create PR turns ink with 1", async ({ page }) => {
    await runAndLand(page);
  });
});

// Last: restarting the app's dev server takes the page down with it for a moment, so nothing runs after it.
test("T-ISL-09: App status says Running, and a restart reads Starting, then Running", async ({ page }) => {
  await open(page);
  const chip = page.getByTestId("editor-app-state");
  await expect(chip).toHaveText("Running", { timeout: 30_000 });
  await expect(chip).toHaveAttribute("data-status", "running");
  await expect(chip).toHaveAccessibleName("App running");
  await expect(chip.getByRole("status")).toHaveCount(1);
  // Restart from the log (the chip opens it): Starting, then Running.
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/app/restart", async (route) => {
    await gate;
    await route.continue();
  });
  await chip.click();
  await expect(page.getByTestId("editor-status-log")).toBeVisible();
  await page.getByTestId("editor-status-pop").getByRole("button", { name: "Restart" }).click();
  await expect(chip).toHaveText("Starting");
  await expect(chip).toHaveAttribute("data-status", "starting");
  release();
  await expect(chip).toHaveText("Running", { timeout: 60_000 });
  await expect(chip).toHaveAttribute("data-status", "running");
});

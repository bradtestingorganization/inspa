// Playwright project `editor-motion` (derived from this file, see e2e/projects.mjs): the inspector's Motion section
// (MO-1, #1507; master doc › Product plan › PM-Specs-MO) on examples/ledgerly, INSPA_AGENT=fake, writing through MO-2's
// /api/motion. On the Sidebar (the component a click on its help toggle selects): Add transition, then a 200 ms ease-out on background-color, a hover fill
// and a pressed scale set in the inspector land in Sidebar.css and show live in the frame; pinning a state writes
// nothing; ⌘Z takes back exactly one step.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const CSS = "src/layout/Sidebar.css";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-motion-");
  seedWorkspace(app, {
    schemaVersion: 1,
    screens: [
      {
        id: "s1",
        route: "/",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 1040,
      },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

const read = () => readFileSync(join(app, CSS), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", {
    timeout: 60_000,
  });
  await expect(page.frameLocator(IFRAME).locator(".sidebar__toggle")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await page.keyboard.press("e");
}

/** Hovers the help toggle until the overlay names what is under it (the Sidebar component), then clicks it. */
async function selectToggle(page: Page) {
  await expect(async () => {
    const f = await page.locator(IFRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(IFRAME)
      .locator(".sidebar__toggle")
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        // In the button's own padding, so the deepest element there is the button itself.
        return { x: b.left + 4, y: b.top + 4 };
      });
    await page.mouse.move(5, 5);
    const at = { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
    if (at.y > 840) {
      // The help toggle sits at the bottom of the sidebar (y 943 of Ledgerly's 1000 px page, so the frame is 1040
      // tall): ⌃-wheel out a step about the window's top until it is on screen, keeping the frame live.
      await page.mouse.move(720, 120);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 15);
      await page.keyboard.up("Control");
      throw new Error(`toggle below the window (${Math.round(at.y)})`);
    }
    await page.mouse.move(at.x, at.y);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", /^(Sidebar|button)$/, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
}

/** The selection's computed style in the frame: the Sidebar component's root (`<aside className="sidebar">`). */
const live = (page: Page) =>
  page
    .frameLocator(IFRAME)
    .locator(".sidebar")
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        duration: cs.transitionDuration,
        property: cs.transitionProperty,
        easing: cs.transitionTimingFunction,
        bg: cs.backgroundColor,
        scale: cs.scale,
      };
    });

test("MO-1: a hover transition and a pressed scale set in the inspector land in source, show live, one ⌘Z each", async ({ page }, info) => {
  test.setTimeout(240_000);
  await open(page);
  const accent = await page
    .frameLocator(IFRAME)
    .locator("body")
    .evaluate(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--color-accent)";
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
  await selectToggle(page);

  const head = page.getByTestId("editor-design-motion-head");
  await expect(head).toBeVisible({ timeout: 15_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  const add = page.getByTestId("editor-motion-add");
  await expect(add).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("motion-empty.png") });

  // Add transition: POL-Motion's 140 ms ease-out, then the property and the duration.
  await add.click();
  await expect.poll(read, { timeout: 15_000 }).toContain("transition: all 140ms ease-out;");
  await page.getByTestId("editor-motion-property").locator("select").selectOption("background-color");
  await expect.poll(read, { timeout: 15_000 }).toContain("transition: background-color 140ms ease-out;");
  const dur = page.getByTestId("editor-motion-duration").locator("input");
  await dur.fill("200");
  await dur.press("Enter");
  await expect.poll(read, { timeout: 15_000 }).toContain("transition: background-color 200ms ease-out;");
  await expect(dur).toHaveValue("200");
  await expect(page.getByTestId("editor-motion-easing").locator("select")).toHaveValue("ease-out");
  await expect.poll(async () => (await live(page)).duration, { timeout: 30_000 }).toBe("0.2s");
  expect(await live(page)).toMatchObject({
    property: "background-color",
    easing: "ease-out",
  });

  // Pin hover: the frame shows the state, the source is untouched until a value changes.
  const afterTransition = read();
  await page.getByTestId("editor-motion-pin-hover").click();
  await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing hover on the frame");
  await page.waitForTimeout(500);
  expect(read()).toBe(afterTransition);
  const fill = page.getByTestId("editor-motion-hover-background-color").locator("input");
  await fill.fill("var(--color-accent)");
  await fill.press("Enter");
  await expect.poll(read, { timeout: 15_000 }).toContain(".sidebar:hover {\n  background-color: var(--color-accent);\n}");
  // Live: with hover pinned, the toggle's fill is the accent once hot reload brings the rule in.
  await expect.poll(async () => (await live(page)).bg, { timeout: 30_000 }).toBe(accent);
  await page.screenshot({ path: info.outputPath("motion-hover-pinned.png") });
  await expect(page.getByTestId("editor-motion-play")).toBeVisible();

  // Press: pin it, scale it, see it in the frame.
  const afterHover = read();
  await page.getByTestId("editor-motion-pin-active").click();
  await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing press on the frame");
  const scale = page.getByTestId("editor-motion-active-scale").locator("input");
  await scale.fill("0.97");
  await scale.press("Enter");
  await expect.poll(read, { timeout: 15_000 }).toMatch(/\.sidebar:active \{\n {2}scale: 0\.97;\n\}/);
  // In the frame: the :active rule is in its live stylesheets after hot reload, and with Press pinned the overlay's
  // forced copy shows it on the selected element (#1685: the editor names the element in inspa:force-state).
  const activeRule = () =>
    page
      .frameLocator(IFRAME)
      .locator("body")
      .evaluate(() => {
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          for (const r of Array.from(rules))
            if (r instanceof CSSStyleRule && r.selectorText === ".sidebar:active") return r.style.getPropertyValue("scale").trim();
        }
        return null;
      });
  await expect.poll(activeRule, { timeout: 30_000 }).toBe("0.97");
  await expect.poll(async () => (await live(page)).scale, { timeout: 30_000 }).toBe("0.97");
  await expect(page.getByTestId("editor-motion-reduced")).toContainText("reduce motion");
  await page.screenshot({ path: info.outputPath("motion-press-pinned.png") });

  // One ⌘Z takes back the press scale and nothing else.
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(read, { timeout: 15_000 }).toBe(afterHover);
  await expect.poll(activeRule, { timeout: 30_000 }).toBe(null);
  await expect.poll(async () => (await live(page)).scale, { timeout: 30_000 }).toBe("none");
});

// Polish pass (POL-Motion, POL-Feel; .claude/skills/polish-pass): runs only with INSPA_POLISH_DIR set, after the test
// above has left a 200 ms ease-out transition and a hover fill in Sidebar.css. Saves the Motion section at 1x and 2x,
// light and dark, with reduced motion, and with keyboard focus; records a short video of pinning states and Play; and
// writes the measurements (long tasks, hit targets, labels, focus ring, contrast, animated properties) to motion-polish.json.
test("polish: Motion section, light and dark, 1x and 2x, reduced motion, keyboard focus, video", async ({ browser }) => {
  const out = process.env.INSPA_POLISH_DIR;
  test.skip(!out, "set INSPA_POLISH_DIR to save the polish evidence");
  test.setTimeout(300_000);
  const runs = [
    { name: "light-1x", theme: "light", dsf: 1, reduced: false, video: true },
    { name: "light-2x", theme: "light", dsf: 2, reduced: false, video: false },
    { name: "dark-1x", theme: "dark", dsf: 1, reduced: false, video: false },
    { name: "dark-2x", theme: "dark", dsf: 2, reduced: false, video: false },
    { name: "reduced-2x", theme: "light", dsf: 2, reduced: true, video: false },
  ] as const;
  const report: Record<string, unknown> = {};
  for (const run of runs) {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: run.dsf,
      reducedMotion: run.reduced ? "reduce" : "no-preference",
      ...(run.video ? { recordVideo: { dir: `${out}/video`, size: { width: 1440, height: 900 } } } : {}),
    });
    const page = await ctx.newPage();
    await page.addInitScript((t) => {
      localStorage.setItem("inspa:chrome-theme", t);
      const w = window as unknown as { __lt: number[] };
      w.__lt = [];
      try {
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) w.__lt.push(Math.round(e.duration));
        }).observe({ type: "longtask", buffered: false });
      } catch {
        /* no longtask support */
      }
    }, run.theme);
    await open(page);
    await selectToggle(page);
    const head = page.getByTestId("editor-design-motion-head");
    await expect(head).toBeVisible({ timeout: 15_000 });
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    const section = page.getByTestId("editor-motion");
    // The click can land on the help toggle's <button> instead of the Sidebar: give whichever it is a transition.
    const add = page.getByTestId("editor-motion-add");
    await expect(add.or(page.getByTestId("editor-motion-transition"))).toBeVisible({ timeout: 15_000 });
    if (await add.isVisible()) {
      await add.click();
      await page.getByTestId("editor-motion-property").locator("select").selectOption("background-color");
      const dur = page.getByTestId("editor-motion-duration").locator("input");
      await dur.fill("200");
      await dur.press("Enter");
      await expect(dur).toHaveValue("200");
    }
    report[`${run.name}-selection`] = await page
      .getByTestId("editor-hover")
      .getAttribute("data-name")
      .catch(() => null);
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    // Long tasks are counted from here: the interaction, not the app's first load.
    await page.evaluate(() => ((window as unknown as { __lt: number[] }).__lt = []));
    await page.screenshot({ path: `${out}/motion-${run.name}-before.png` });

    // Hover over the pins (same-frame hover), pin Hover, Play, pin Press, unpin.
    for (const id of ["hover", "active", "focusVisible"]) await page.getByTestId(`editor-motion-pin-${id}`).hover();
    await page.getByTestId("editor-motion-pin-hover").click();
    await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing hover on the frame");
    const fill = page.getByTestId("editor-motion-hover-background-color").locator("input");
    if (!(await fill.inputValue())) {
      await fill.fill("var(--color-accent)");
      await fill.press("Enter");
      await expect(page.getByTestId("editor-motion-play")).toBeVisible({ timeout: 15_000 });
    }
    // Wait for the frame to show the pinned hover fill (hot reload in, transition over) on whichever element is
    // selected, and record whether it did: pinning Hover on a :hover rule that already exists doesn't always show it
    // on a fresh page (overlay, noted on #1507). The first test asserts the live fill; this one saves the evidence.
    const selected = report[`${run.name}-selection`] === "button" ? ".sidebar__toggle" : ".sidebar";
    const want = await fill.inputValue();
    const showsFill = () =>
      page
        .frameLocator(IFRAME)
        .locator(selected)
        .evaluate((el, value) => {
          const probe = document.createElement("i");
          probe.style.backgroundColor = value;
          document.body.append(probe);
          const c = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return getComputedStyle(el).backgroundColor === c;
        }, want);
    report[`${run.name}-hover-fill-on-frame`] = await expect
      .poll(showsFill, { timeout: 10_000 })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    await page.getByTestId("editor-motion-state").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/motion-${run.name}-hover-pinned.png` });
    await section.screenshot({ path: `${out}/motion-${run.name}-section-hover-pinned.png` });
    if (run.name === "light-1x" || run.name === "reduced-2x") {
      await page.getByTestId("editor-motion-pin-hover").click();
      await expect(page.getByTestId("editor-motion-pinned")).toHaveCount(0);
      await page.getByTestId("editor-motion-play").click();
      await page.waitForTimeout(700);
      await page.getByTestId("editor-motion-pin-active").click();
      await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing press on the frame");
      await page.waitForTimeout(400);
      await page.getByTestId("editor-motion-state").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${out}/motion-${run.name}-press-pinned.png` });
      await page.getByTestId("editor-motion-pin-active").click();
      // A camera move with the section open: ⌃-wheel out and back in.
      await page.mouse.move(600, 400);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 30);
      await page.mouse.wheel(0, -30);
      await page.keyboard.up("Control");
      await page.waitForTimeout(300);
    }
    // Keyboard focus: focus the duration field, then Tab to the next control.
    await page.getByTestId("editor-motion-property").locator("select").focus();
    await page.keyboard.press("Tab");
    await page.waitForTimeout(150);
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName,
        testid: el.closest("[data-testid]")?.getAttribute("data-testid"),
        outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
        boxShadow: cs.boxShadow,
      };
    });
    await section.screenshot({ path: `${out}/motion-${run.name}-keyboard-focus.png` });
    const audit = await section.evaluate((root) => {
      const lum = (c: string) => {
        const m = c.match(/[\d.]+/g);
        if (!m) return null;
        const [r = 0, g = 0, b = 0, a] = m.map(Number);
        if (a === 0) return null;
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bgOf = (el: Element | null): number => {
        for (let e = el; e; e = e.parentElement) {
          const l = lum(getComputedStyle(e).backgroundColor);
          if (l !== null) return l;
        }
        return 1;
      };
      const small: string[] = [];
      const unlabeled: string[] = [];
      for (const el of Array.from(root.querySelectorAll<HTMLElement>("button, select, input, [role=button]"))) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.height < 24 || r.width < 24))
          small.push(`${el.tagName} ${el.getAttribute("data-testid") ?? el.textContent?.trim()} ${Math.round(r.width)}x${Math.round(r.height)}`);
        const name = el.getAttribute("aria-label") || el.textContent?.trim() || el.closest("label")?.textContent?.trim() || el.getAttribute("title");
        if (!name) unlabeled.push(`${el.tagName} ${el.getAttribute("data-testid") ?? ""}`);
      }
      const lowContrast: string[] = [];
      let minContrast = 21;
      for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim());
        if (!own || !el.getClientRects().length) continue;
        const fg = lum(getComputedStyle(el).color);
        if (fg === null) continue;
        const bg = bgOf(el);
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        minContrast = Math.min(minContrast, ratio);
        if (ratio < 4.5) lowContrast.push(`${el.tagName}.${el.className} "${el.textContent!.trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
      }
      const layoutAnimated: string[] = [];
      for (const el of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        const cs = getComputedStyle(el);
        const props = cs.transitionProperty.split(",").map((s) => s.trim());
        const durs = cs.transitionDuration.split(",").map((s) => parseFloat(s));
        props.forEach((p, i) => {
          if ((durs[i % durs.length] ?? 0) > 0 && ["all", "width", "height", "top", "left"].includes(p))
            layoutAnimated.push(`${el.tagName}.${el.className}: ${p} ${cs.transitionDuration}`);
        });
      }
      return { small, unlabeled, minContrast: Number(minContrast.toFixed(2)), lowContrast, layoutAnimated };
    });
    const longTasks = await page.evaluate(() => (window as unknown as { __lt: number[] }).__lt);
    report[run.name] = { focus, longTasks, ...audit };
    const video = page.video();
    await ctx.close();
    if (video) report[`${run.name}-video`] = await video.path();
  }
  writeFileSync(`${out}/motion-polish.json`, JSON.stringify(report, null, 2));
});

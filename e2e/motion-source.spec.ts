// On examples/ledgerly with the fake agent: a hover colour and a 200 ms ease-out transition set through POST /api/motion on the sidebar's
// help toggle land in Sidebar.css, show live in the app frame (hot reload: the toggle's computed transition and its
// :hover rule), and ⌘Z in the editor reverts the file and the frame. GET /api/motion reads it back.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const CSS = "src/layout/Sidebar.css";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-motion-source-");
  seedWorkspace(app, { schemaVersion: 1, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const url = (p: string) => new URL(p, baseUrl).toString();
const headers = () => ({ origin: new URL(baseUrl).origin });
const read = (f: string) => readFileSync(join(designDir(app), f), "utf8");

/** Ledgerly's help toggle, `<button className="sidebar__toggle">`, as `file:line:col`. */
function toggleSrc(): string {
  const lines = read("src/layout/Sidebar.tsx").split("\n");
  const line = lines.findIndex((l) => l.includes('className="sidebar__toggle"')) - 2;
  expect(lines[line]).toMatch(/^\s*<button$/);
  return `src/layout/Sidebar.tsx:${line + 1}:${lines[line]!.indexOf("<") + 1}`;
}

test("a hover colour and a 200 ms ease-out land in Sidebar.css, show live, and ⌘Z reverts", async ({ page, request }, info) => {
  test.setTimeout(300_000);
  const before = read(CSS);
  const sel = toggleSrc();
  await page.setViewportSize({ width: 1440, height: 900 });
  // The canvas opens the original first; a change sent before that would not start a design.
  const opened = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/designs/open");
  await page.goto(baseUrl);
  await opened;
  const frame = page.locator('[data-frame="s1"]');
  await expect(frame.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = frame.locator("iframe.ed-app").contentFrame();
  const toggle = doc.locator(".sidebar__toggle");
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  const style = () =>
    toggle.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { duration: cs.transitionDuration, property: cs.transitionProperty, easing: cs.transitionTimingFunction };
    });
  expect((await style()).duration).toBe("0s");

  const got = await request.get(url(`/api/motion?sel=${encodeURIComponent(sel)}`), { headers: headers() });
  expect(got.status(), await got.text()).toBe(200);
  expect(await got.json()).toMatchObject({ system: "css", writable: true, transition: [] });

  const res = await request.post(url("/api/motion"), {
    headers: headers(),
    data: {
      sel,
      route: "/",
      patch: {
        transition: [{ property: "background-color", durationMs: 200, easing: "ease-out", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: "var(--color-accent)" }] },
      },
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, files: [CSS], step: expect.any(Number) });
  expect(read(CSS)).toContain("transition: background-color 200ms ease-out;");
  expect(read(CSS)).toContain(".sidebar__toggle:hover {\n  background-color: var(--color-accent);\n}");

  // Live: hot reload brings the transition into the frame, and hovering the toggle shows the accent background.
  await expect.poll(async () => (await style()).duration, { timeout: 60_000 }).toBe("0.2s");
  expect(await style()).toMatchObject({ property: "background-color", easing: "ease-out" });
  // The hover rule is in the frame's live stylesheets (the canvas keeps the pointer, so the state is read, not hovered;
  // pinning it for preview is the overlay's `inspa:force-state`, #265).
  const hoverRule = () =>
    toggle.evaluate(() => {
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const r of Array.from(rules)) {
          if (r instanceof CSSStyleRule && r.selectorText === ".sidebar__toggle:hover") return r.style.getPropertyValue("background-color").trim();
        }
      }
      return null;
    });
  await expect.poll(hoverRule, { timeout: 10_000 }).toBe("var(--color-accent)");
  await page.screenshot({ path: info.outputPath("motion-hover-live.png") });

  // ⌘Z in the editor takes the step back: the file and the frame.
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => read(CSS), { timeout: 60_000 }).toBe(before);
  await expect.poll(async () => (await style()).duration, { timeout: 60_000 }).toBe("0s");
  await expect.poll(hoverRule, { timeout: 10_000 }).toBe(null);
});

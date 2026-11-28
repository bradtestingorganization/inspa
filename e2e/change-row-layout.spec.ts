// Playwright project `change-row-layout` (derived from this file, see e2e/projects.mjs): the Changes row keeps its title readable next to the design-check badge (#1495): short and 60-character titles, with and without the time, "On system" and "Added 12 off-system", at the narrowest, default and widest panel, 1280 and 1680 wide, light and dark → the title is on one line, never narrower than a floor, never under the badge
//
// Layout check for the badge on each change (#1495). The badge once took the title's room (the title was
// 26px wide and wrapped letter by letter). The row's rule now: the title owns the flexible space, and the
// badge is short and sits on the title's line inside the row height ("On system" is a check mark, a count
// is the warn mark and the number; the words are the badge's name). The session and its stored findings are served from a fixture here, so every
// combination is on screen at once; the styles and the component are the real ones.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** The title is never narrower than this, whatever stands next to it. */
const TITLE_FLOOR = 60;
/** At the narrowest panel the grouped list (a screen's changes sit indented under its heading) leaves the title less room: still readable, never squeezed to a sliver. */
const TITLE_FLOOR_NARROW = 30;
/** `--ip-row`: a closed row's head is exactly this tall. */
const ROW = 28;
const SHORT = "make it stand out";
const LONG = "make the invoices header stand out more on the billing pages"; // 60 characters
const AT = "2026-11-14T10:00:00.000Z";
const finding = (i: number) => ({ file: "src/layout/PageHeader.tsx", line: 10 + i, kind: "color", value: `#fde68${i % 10}`, suggestion: "--color-warning-bg" });
/** Every combination: title length × time shown × on system or 12 findings. Step 8 is the current one (open). */
const COMBOS = [SHORT, LONG].flatMap((title) => [false, true].flatMap((timed) => [0, 12].map((off) => ({ title, timed, off }))));
const steps = [
  { n: 0, kind: "manual", summary: "Session start", at: AT },
  ...COMBOS.map((c, i) => ({
    n: i + 1,
    kind: "prompt",
    prompt: c.title,
    route: "/",
    at: AT,
    ...(c.timed ? { timing: { queuedAt: AT, mode: "scoped", agentStartedMs: 200, firstToolMs: 900, firstWriteMs: 4000, agentFinishedMs: 8000, doneMs: 8400 } } : {}),
  })),
];
const entries = COMBOS.map((c, i) => ({
  id: `t${i + 1}`,
  prompt: c.title,
  selection: { src: "src/layout/PageHeader.tsx:8:7", component: "PageHeader" },
  status: "done",
  progress: [],
  files: ["src/layout/PageHeader.tsx"],
  findings: Array.from({ length: c.off }, (_, k) => finding(k)),
  step: i + 1,
}));

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-change-row-layout-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

interface RowBox {
  n: number;
  open: boolean;
  badge: string | null;
  /** The badge is on the title's line (null: no badge in sight). */
  sameLine: boolean | null;
  headHeight: number;
  timeShown: boolean;
  badgeShown: boolean;
  title: { x: number; y: number; w: number; h: number; lineHeight: number; clipped: boolean };
  row: { x: number; y: number; w: number; h: number };
  overlap: boolean;
  time: boolean;
}

/** Where each row's title and badge are, as rendered. */
function measure(page: Page): Promise<RowBox[]> {
  return page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="history-step-"]')).flatMap((li: HTMLElement) => {
      const n = Number(li.dataset.testid!.replace("history-step-", ""));
      const title = li.querySelector<HTMLElement>(".ip-history-title");
      const row = li.querySelector<HTMLElement>(".ip-history-row");
      if (!n || !title || !row) return [];
      const badge = li.querySelector<HTMLElement>(`[data-testid="history-check-${n}"]`);
      const t = box(title);
      const b = badge ? box(badge) : null;
      const shown = !!b && b.w > 4 && b.h > 4;
      const overlap = !!b && shown && !(b.x >= t.x + t.w || b.x + b.w <= t.x || b.y >= t.y + t.h || b.y + b.h <= t.y);
      return [
        {
          n,
          open: li.hasAttribute("data-open"),
          badge: badge ? (badge.getAttribute("aria-label") ?? badge.textContent) : null,
          sameLine: !!b && shown ? Math.abs(b.y + b.h / 2 - (t.y + t.h / 2)) < 6 : null,
          headHeight: box(li.querySelector(".ip-history-head")!).h,
          timeShown: !!li.querySelector<HTMLElement>(".ip-timing-total")?.offsetWidth,
          badgeShown: shown,
          title: { ...t, lineHeight: parseFloat(getComputedStyle(title).lineHeight) || 18, clipped: title.scrollWidth > title.clientWidth },
          row: box(row),
          overlap,
          time: !!li.querySelector(".ip-timing-total"),
        },
      ];
    });
  });
}

test("the title keeps its room beside the badge: one line, above a floor, at every panel width, window width and theme", async ({ page }) => {
  test.setTimeout(240_000);
  await page.route("**/api/session", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { session: { id: "layout", name: "Layout", cur: COMBOS.length, steps } } }) : route.fallback()));
  await page.route("**/api/session/thread", (route) => route.fulfill({ json: { session: "layout", entries } }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(page.frameLocator(APP_FRAME).getByRole("heading", { name: "Invoices", level: 1 })).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "history");
  await expect(page.locator('[data-testid^="history-check-"]')).toHaveCount(COMBOS.length, { timeout: 20_000 });
  expect(LONG).toHaveLength(60);

  const handle = page.getByRole("separator", { name: /^Resize/ }).last();
  const resizeTo = async (width: number) => {
    for (let i = 0; i < 4 && Number(await handle.getAttribute("aria-valuenow")) !== width; i++) {
      const now = Number(await handle.getAttribute("aria-valuenow"));
      const box = (await handle.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - (width - now), y, { steps: 4 }); // the right panel grows to the left
      await page.mouse.up();
    }
    expect(Number(await handle.getAttribute("aria-valuenow"))).toBe(width);
  };
  const min = Number(await handle.getAttribute("aria-valuemin"));
  const max = Number(await handle.getAttribute("aria-valuemax"));
  const normal = Number(await handle.getAttribute("aria-valuenow"));
  const seen: string[] = [];

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const viewport of [1280, 1680]) {
      await page.setViewportSize({ width: viewport, height: 900 });
      for (const panel of [min, normal, max]) {
        await resizeTo(panel);
        const rows = await measure(page);
        expect(rows).toHaveLength(COMBOS.length);
        for (const r of rows) {
          const c = COMBOS[r.n - 1]!;
          const where = `${scheme}, window ${viewport}, panel ${panel}, row ${r.n} (${c.title.length} chars, ${c.timed ? "with" : "without"} time, ${c.off ? "Added 12 off-system" : "On system"}${r.open ? ", open" : ""})`;
          expect(r.badge, where).toBe(c.off ? "Added 12 off-system" : "On system");
          expect(r.time, where).toBe(c.timed);
          // The title has room: never under the floor, inside its row, and the badge is not on top of it.
          expect(r.title.w, `title width: ${where}`).toBeGreaterThanOrEqual(panel === min ? TITLE_FLOOR_NARROW : TITLE_FLOOR);
          expect(r.title.y, `title inside its row: ${where}`).toBeGreaterThanOrEqual(r.row.y - 1);
          expect(r.title.x + r.title.w, `title inside its row: ${where}`).toBeLessThanOrEqual(r.row.x + r.row.w + 1);
          expect(r.overlap, `badge over the title: ${where}`).toBe(false);
          // One line: a closed row always (it ends in an ellipsis when it runs out), and the short title in the open row too.
          if (!r.open || c.title === SHORT) expect(r.title.h, `title on one line: ${where}`).toBeLessThan(r.title.lineHeight * 1.5);
          // The ellipsis only when the room is really gone: the short title is whole from the default panel up.
          if (c.title === SHORT && panel >= normal) expect(r.title.clipped, `short title cut: ${where}`).toBe(false);
          // A count is always in sight, on the title's line; a closed row is exactly the row height.
          if (c.off) expect(r.badgeShown, `count in sight: ${where}`).toBe(true);
          if (!r.open && r.badgeShown) expect(r.sameLine, `badge on the title's line: ${where}`).toBe(true);
          if (!r.open) expect(r.headHeight, `row height: ${where}`).toBe(ROW);
          // The time stays in the head from the default panel up.
          if (c.timed && panel >= normal) expect(r.timeShown, `time in sight: ${where}`).toBe(true);
        }
        seen.push(`${scheme}/${viewport}/${panel}`);
      }
    }
  }
  expect(seen).toHaveLength(12);

  // An open row with the count: the short title is still on one line and the row lists the findings.
  await resizeTo(normal);
  await page.getByTestId("history-check-2").click();
  const opened = (await measure(page)).find((r) => r.n === 2)!;
  expect(opened.open).toBe(true);
  expect(opened.title.h).toBeLessThan(opened.title.lineHeight * 1.5);
  expect(opened.title.w).toBeGreaterThanOrEqual(TITLE_FLOOR);
  await expect(page.getByTestId("history-findings-2").getByTestId("history-finding")).toHaveCount(12);
});

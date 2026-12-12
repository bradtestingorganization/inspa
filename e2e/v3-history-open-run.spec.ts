// V3-10 History after open runs (#1300): prompts sent with nothing selected are anchored on the app's entry and record
// no screen. Scrubbing back must never turn frames into blank "No picture" cards, and a change's File line names the
// file the run changed, not the entry it was anchored on.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeEach(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-v3-history-open-");
  const started = await startInspa(app, {});
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("#1300: scrubbing past open runs never paints a blank card over a frame, and File names the changed file", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
  const steps = page.getByTestId("editor-steps");
  for (const p of ["One tweak to spacing", "Two tweak to spacing", "Three tweak to spacing"]) {
    const before = (await steps.getAttribute("aria-label")) ?? "";
    // What the composer sends with nothing selected (hostComposer `openTargetFor`).
    await page.evaluate(
      (pr) =>
        window.dispatchEvent(
          new CustomEvent("inspa:prompt", { detail: { prompt: pr, target: { kind: "open", visible: ["/invoices", "/customers", "/dashboard"] } } }),
        ),
      p,
    );
    await expect(steps).not.toHaveAttribute("aria-label", before, { timeout: 60_000 });
  }

  // What each frame shows (its live app or its snapshot): viewing the past must not hide any of it.
  const shows = () =>
    page
      .getByTestId("editor-frame")
      .evaluateAll((els) =>
        els.map((el) =>
          Array.from(el.querySelectorAll<HTMLElement>("iframe.ed-app, img.ed-snap")).some((m) => m.offsetWidth > 0 && getComputedStyle(m).display !== "none"),
        ),
      );
  const showing = await shows();

  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(3, { timeout: 10_000 });
  await list.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("history-viewing")).toContainText("Viewing 2 turns ago", { timeout: 5000 });

  const covers = page.getByTestId("history-viewing-cover");
  await expect(covers.first()).toBeVisible();
  // Every cover has its answer: a picture lookup still running shows "Finding the picture…" (data-view "shot", no img).
  await expect(covers.locator(".ed-hist-viewing-why")).toHaveCount(0);
  // No cover paints a blank card: a cover without a picture is see-through and carries the note.
  const looks = await covers.evaluateAll((els) =>
    els.map((el) => ({
      view: el.getAttribute("data-view"),
      bg: getComputedStyle(el).backgroundColor,
      img: !!el.querySelector("img"),
      note: el.querySelector('[data-testid="history-viewing-note"]')?.textContent ?? null,
    })),
  );
  expect(looks.length).toBeGreaterThan(0);
  for (const l of looks) {
    if (l.img) continue;
    expect(l.view, JSON.stringify(l)).not.toBe("shot");
    expect(l.bg, JSON.stringify(l)).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    if (l.view === "missing") expect(l.note).toMatch(/^No picture from \d{1,2}:\d{2}$/);
  }
  const viewingShows = await shows();
  expect(viewingShows.filter(Boolean).length, `before ${JSON.stringify(showing)} viewing ${JSON.stringify(viewingShows)}`).toBeGreaterThanOrEqual(
    showing.filter(Boolean).length,
  );
  await page.screenshot({ path: info.outputPath("viewing-2-turns-ago.png") });

  // ↵ opens the change: its File line names the file the run changed.
  await page.keyboard.press("Enter");
  const file = page.getByTestId("history-file").first();
  await expect(file).toBeVisible({ timeout: 5000 });
  await expect(file).toHaveText("src/customers/CustomersPage.tsx");
  await expect(page.getByTestId("history-file").filter({ hasText: "main.tsx" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("change-opened.png") });
});

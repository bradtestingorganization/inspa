// Playwright project `editor-explore-frame` (derived from this file, see e2e/projects.mjs): an explore draft's frame on
// the new editor's canvas renders the draft itself (#315; master doc › MODE-Drafts, FR-19), over the real daemon's
// explore-draft routes on a demo copy:
//   1. An explore draft made through `POST /api/explore-drafts`.
//   2. Its frame's iframe loads the app's component page (the harness on the app's origin), not a path on inspa's own
//      origin: before the fix the root-relative page fell through to inspa's SPA and the frame drew a nested editor.
//   3. The frame shows the draft's own markup and no editor inside it.
// Make this on a sketch (#315, P0-12; master doc › PF-Explore, "Sketch to lo-fi draft"; #449, #775) lives here too, on
// its own demo copy and daemon, over `POST /api/sketch-drafts` (one editor-* project, not two: a kit change runs every
// editor-* spec, and #514 keeps that under the full shard count, see e2e/affected.test.mjs):
//   4. P, then a loop drawn over a screen: the ring shows Make this in that frame's header.
//   5. Make this: one explore draft (Decisions › Defaults: one result), lo-fi, with the screen as its parent, joins the
//      canvas as a frame; the toast names it; the marks leave the canvas.
//   6. A sketch with no ring (an arrow alone) shows no Make this on a screen: there is nothing to lay out.
//   7. A ring on an empty draft frame: Make this makes the lo-fi explore draft there too, with no screen as its parent.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

test.describe("explore draft frame", () => {
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/invoices",
        label: "Invoices",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
    flows: [],
  };
  const MARK = "Explore frame render check";

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-explore-frame-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
    const res = await request.post(
      new URL("/api/explore-drafts", baseUrl).toString(),
      {
        headers: { origin: new URL(baseUrl).origin },
        data: {
          name: "plans",
          intent: { asked: "Plans page" },
          files: {
            "A.tsx": `export default function PlansDraft() { return <main data-draft="plans">${MARK}</main>; }\n`,
          },
        },
      },
    );
    expect(res.status(), await res.text()).toBe(200);
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    expect(
      app && existsSync(app),
      `demo copy ${app} should be removed`,
    ).toBeFalsy();
  });

  test("an explore draft's frame renders the draft from the app's harness, not a nested editor", async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-rail")).toBeVisible({
      timeout: 30_000,
    });
    const frame = page.locator('[data-frame="explore:plans"]');
    await expect(frame).toHaveCount(1, { timeout: 30_000 });

    const iframe = frame.locator("iframe.ed-app");
    await expect(iframe).toHaveCount(1, { timeout: 15_000 });
    const src = (await iframe.getAttribute("src")) ?? "";
    const url = new URL(src, baseUrl);
    expect(url.origin, `explore frame src ${src}`).not.toBe(
      new URL(baseUrl).origin,
    );
    expect(url.pathname).toBe("/__inspa/component");
    expect(url.searchParams.get("name")).toBe("PlansDraft");

    const inside = frame.frameLocator("iframe.ed-app");
    await expect(inside.locator('[data-draft="plans"]')).toHaveText(MARK, {
      timeout: 30_000,
    });
    await expect(inside.getByTestId("editor-rail")).toHaveCount(0);
    await frame.scrollIntoViewIfNeeded();
    await frame.screenshot({ path: info.outputPath("explore-frame.png") });
  });
});

test.describe("Make this", () => {
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/invoices",
        label: "Invoices",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
    flows: [],
    // An empty blank draft frame beside the screen (FR-9), for test 7.
    blankDrafts: [
      { id: "d1", draft: "welcome", x: 1400, y: 0, w: 640, h: 480, items: [] },
    ],
  };

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-make-this-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    expect(
      app && existsSync(app),
      `demo copy ${app} should be removed`,
    ).toBeFalsy();
  });

  async function open(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-rail")).toBeVisible({
      timeout: 30_000,
    });
    const screen = page.locator('[data-frame="s1"]');
    await expect(screen).toHaveCount(1, { timeout: 30_000 });
    await expect(screen.locator("iframe.ed-app")).toHaveCount(1, {
      timeout: 30_000,
    });
    return screen;
  }

  /** A loop in the middle of `box`: the Sketch tool reads it as a ring. */
  async function drawLoop(
    page: Page,
    box: { x: number; y: number; width: number; height: number },
  ) {
    const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const rx = Math.min(140, box.width / 4);
    const ry = Math.min(60, box.height / 4);
    await page.mouse.move(c.x + rx, c.y);
    await page.mouse.down();
    for (let i = 1; i <= 32; i++) {
      const t = (2 * Math.PI * i) / 32;
      await page.mouse.move(c.x + rx * Math.cos(t), c.y + ry * Math.sin(t));
    }
    await page.mouse.up();
  }

  async function exploreDrafts(
    page: Page,
  ): Promise<
    { id: string; fidelity?: string; parent?: { route: string } | null }[]
  > {
    const res = await page.request.get(
      new URL("/api/explore-drafts", baseUrl).toString(),
    );
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { drafts?: unknown[] } | unknown[];
    return (Array.isArray(body) ? body : (body.drafts ?? [])) as {
      id: string;
      fidelity?: string;
      parent?: { route: string } | null;
    }[];
  }

  test("a ring over a screen and Make this: one lo-fi explore draft beside it, no agent run, the marks leave", async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    const screen = await open(page);
    const box = (await screen.locator("iframe.ed-app").boundingBox())!;
    const before = await exploreDrafts(page);

    await page.mouse.move(box.x + 20, box.y + 20);
    await page.keyboard.press("p");
    await expect(page.getByTestId("editor-sketch")).toHaveAttribute(
      "data-on",
      "",
    );
    await drawLoop(page, box);
    await expect(
      page.locator("[data-testid=editor-sketch-mark][data-kind=ring]"),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");

    const chip = screen.getByTestId("editor-frame-make-this");
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute("title", /lo-fi draft/);
    await screen.screenshot({ path: info.outputPath("make-this-chip.png") });
    await chip.click();

    // The daemon kept one, lo-fi, beside the screen, named after it; its frame joins the canvas.
    await expect
      .poll(async () => (await exploreDrafts(page)).length, { timeout: 30_000 })
      .toBe(before.length + 1);
    const rec = (await exploreDrafts(page)).find(
      (d) => !before.some((b) => b.id === d.id),
    )!;
    expect(rec.id).toMatch(/^invoices-[a-z0-9]+$/);
    expect(rec.fidelity).toBe("lo-fi");
    expect(rec.parent?.route).toBe("/invoices");
    const made = page.locator(`[data-frame="explore:${rec.id}"]`);
    await expect(made).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByText(`Made a lo-fi draft, ${rec.id}`)).toBeVisible();
    await expect(page.getByTestId("editor-sketch-mark")).toHaveCount(0);
    await expect(chip).toHaveCount(0);
    await made.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("make-this-made.png") });
  });

  test("an arrow alone over a screen shows no Make this: there is no box to lay out", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const screen = await open(page);
    const box = (await screen.locator("iframe.ed-app").boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.keyboard.press("p");
    await page.mouse.move(box.x + 200, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 500, box.y + 320, { steps: 12 });
    await page.mouse.up();
    await expect(
      page.locator("[data-testid=editor-sketch-mark][data-kind=arrow]"),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(screen.getByTestId("editor-frame-make-this")).toHaveCount(0);
  });

  test("a ring on a draft frame and Make this: one lo-fi explore draft from the draft, with no screen as its parent", async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    await open(page);
    const draft = page.locator('[data-frame="bd:d1"]');
    await expect(draft).toHaveCount(1, { timeout: 30_000 });
    // Fit all (⇧1): the draft frame beside the screen comes into view.
    await page.mouse.move(700, 450);
    await page.keyboard.press("Shift+!");
    await expect
      .poll(
        async () =>
          (await draft.boundingBox())!.x + (await draft.boundingBox())!.width,
      )
      .toBeLessThan(1440);
    const box = (await draft.boundingBox())!;
    const before = await exploreDrafts(page);
    // Its body, under the header.
    const body = {
      x: box.x,
      y: box.y + 40,
      width: box.width,
      height: box.height - 40,
    };

    await page.mouse.move(body.x + 20, body.y + 20);
    await page.keyboard.press("p");
    await expect(page.getByTestId("editor-sketch")).toHaveAttribute(
      "data-on",
      "",
    );
    await drawLoop(page, body);
    await expect(
      page.locator("[data-testid=editor-sketch-mark][data-kind=ring]"),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");

    const chip = draft.getByTestId("editor-frame-make-this");
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute("title", /lo-fi draft/);
    await chip.click();

    await expect
      .poll(async () => (await exploreDrafts(page)).length, { timeout: 30_000 })
      .toBe(before.length + 1);
    const rec = (await exploreDrafts(page)).find(
      (d) => !before.some((b) => b.id === d.id),
    )!;
    expect(rec.id).toMatch(/^welcome-[a-z0-9]+$/);
    await expect(page.locator(`[data-frame="explore:${rec.id}"]`)).toHaveCount(
      1,
      { timeout: 30_000 },
    );
    await expect(page.getByTestId("editor-sketch-mark")).toHaveCount(0);
    expect(rec.fidelity).toBe("lo-fi");
    expect(rec.parent ?? null).toBeNull();
    await page.screenshot({ path: info.outputPath("make-this-draft.png") });
  });

  test("polish: Make this over a screen in light and dark, at 1x and 2x, with reduced motion and no long tasks", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const out = path.join("test-results", "editor-make-this-shots");
    const runs = [
      {
        name: "light-1x",
        theme: "light",
        scale: 1,
        motion: "no-preference",
        video: true,
      },
      {
        name: "dark-2x",
        theme: "dark",
        scale: 2,
        motion: "no-preference",
        video: false,
      },
      {
        name: "light-reduced",
        theme: "light",
        scale: 1,
        motion: "reduce",
        video: false,
      },
    ] as const;
    for (const r of runs) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: r.scale,
        reducedMotion: r.motion,
        ...(r.video
          ? {
              recordVideo: {
                dir: path.join("test-results", "editor-make-this-video"),
                size: { width: 1440, height: 900 },
              },
            }
          : {}),
      });
      const page = await context.newPage();
      const screen = await open(page);
      await page.evaluate(
        (t) => document.documentElement.setAttribute("data-theme", t),
        r.theme,
      );
      await page.evaluate(() => {
        const w = window as unknown as { __long: number[] };
        w.__long = [];
        new PerformanceObserver((l) =>
          l.getEntries().forEach((e) => w.__long.push(e.duration)),
        ).observe({ type: "longtask", buffered: false });
      });
      const box = (await screen.locator("iframe.ed-app").boundingBox())!;
      const before = await exploreDrafts(page);
      await page.mouse.move(box.x + 20, box.y + 20);
      await page.keyboard.press("p");
      await drawLoop(page, box);
      await page.keyboard.press("Escape");
      const chip = screen.getByTestId("editor-frame-make-this");
      await expect(chip).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(out, `before-${r.name}.png`) });
      await page.evaluate(() => {
        (window as unknown as { __long: number[] }).__long = [];
      });
      await chip.click();
      await expect
        .poll(async () => (await exploreDrafts(page)).length, {
          timeout: 30_000,
        })
        .toBe(before.length + 1);
      const rec = (await exploreDrafts(page)).find(
        (d) => !before.some((b) => b.id === d.id),
      )!;
      await expect(
        page.locator(`[data-frame="explore:${rec.id}"]`),
      ).toHaveCount(1, { timeout: 30_000 });
      await page.waitForTimeout(300);
      const long = await page.evaluate(
        () => (window as unknown as { __long: number[] }).__long,
      );
      await page.screenshot({ path: path.join(out, `after-${r.name}.png`) });
      // Timing is noise on CI's loaded runners (INSPA_E2E_SKIP_PERF, as the perf spec): recorded there, asserted locally.
      test
        .info()
        .annotations.push({
          type: "long tasks",
          description: `${r.name}: ${JSON.stringify(long.map(Math.round))}`,
        });
      if (!process.env.INSPA_E2E_SKIP_PERF)
        expect(
          long.filter((d) => d > 50),
          `long tasks on Make this (${r.name})`,
        ).toEqual([]);
      await context.close();
    }
  });
});

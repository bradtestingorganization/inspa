// Speed budgets (#742): hover highlight, select → Inspector filled, Inspector change → preview,
// ⌘K → palette and canvas pan/zoom frame time, measured with performance marks the UI and the
// overlay leave (packages/ui/src/perf.ts, overlay/client.ts) and checked against
// e2e/perf-budgets.json. Next to them (#1372): the overhead Inspa adds around the agent on an
// edit, from each fake-agent edit's recorded timing. And (#126) the same pan/zoom on a canvas of 40 screens, and the
// time from starting `inspa` next to a dev server that is already running to the canvas showing the app. And (#125) two
// budgets reported and not yet enforced: a direct edit written to the file (Apply styles → on disk) and the first sign
// an agent is working (prompt sent → run strip on screen). Each metric gets warm-up runs that are thrown away, then `samples`
// measured runs; the p95 must be at or under the budget (+ slack). Over budget, the test fails with
// a table of measured vs budget (also attached to the report and printed). Marks in the app frame and
// in the Inspa page have different time origins, so durations across the two use epoch times (timeOrigin + t).
//
// The machine that runs this is often busy, and a busy machine is not a slow product (#1601,
// e2e/perf-fitness.ts). A budget is never scaled: each metric is measured in rounds and the MEDIAN of
// three rounds' p95 is held to the budget as written, with no retry of the test. An over-budget metric
// fails the test only when the machine was fit to measure on (load average per core and a fixed CPU
// benchmark in a Node worker, read outside the page before, between and after the rounds); on a busy
// machine the run says "perf not measured: machine busy" and the test is skipped, not passed.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, type Frame, type Locator, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { APP_FRAME, expectInApp, isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace, selectInApp, startInspa } from "./helpers";
import { conclude, config as rules, measureMetric, type Result } from "./perf-fitness";
import { median, p95 } from "./perf-stats.mjs";

interface Budget {
  label: string;
  p95: number;
  slack?: number;
  /** false: reported in the table, doesn't fail the run (a known gap with a follow-up ticket). */
  enforce?: boolean;
}
const config = JSON.parse(readFileSync(join(product, "e2e", "perf-budgets.json"), "utf8")) as {
  warmup: number;
  samples: number;
  budgets: Record<string, Budget>;
};
const { warmup: WARMUP, samples: SAMPLES } = config;
/** `frame40` (#126): the canvas holds this many screens of the demo while it pans and zooms. */
const MANY_SCREENS = 40;
/** `devToCanvas` (#126): each sample is a whole start of `inspa`, so there are few of them and their median is judged. */
const DEV_WARMUP = 1;
const DEV_STARTS = 5;

// No retry (#1601): a pass must be a pass of the median of the rounds, not the better of two tries.
test.describe.configure({ retries: 0 });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-perf-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Doc = Page | Frame;

/** Epoch times (timeOrigin + startTime) of every mark or measure named `name` in a document. */
const marks = (doc: Doc, name: string) =>
  doc.evaluate((n) => performance.getEntriesByName(n).map((e) => performance.timeOrigin + e.startTime), name);
/** Durations of every measure named `name` in a document. */
const durations = (doc: Doc, name: string) => doc.evaluate((n) => performance.getEntriesByName(n).map((e) => e.duration), name);
const clear = (doc: Doc) =>
  doc.evaluate(() => {
    performance.clearMarks();
    performance.clearMeasures();
  });

/**
 * Wait for a new entry named `name` in `doc` (past the first `n`, at or after epoch time `after`);
 * return the epoch time of the FIRST such entry (#794). The poll only checks every 100+ ms, so
 * taking the newest instead picked up later re-renders (e.g. the Inspector re-marking once the
 * component's usage count arrives) and read them as the time the first one took.
 */
async function nextMark(doc: Doc, name: string, n: number, after = -Infinity): Promise<number> {
  let first: number | undefined;
  await expect
    .poll(async () => (first = (await marks(doc, name)).slice(n).find((t) => t >= after)) !== undefined, { timeout: 10_000 })
    .toBe(true);
  return first!;
}

/** rAF intervals on `page` while `act` runs (same method as canvas-perf.spec.ts). */
async function frameTimes(page: Page, act: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ft = [];
    w.__ftOn = true;
    let last = 0;
    const tick = (t: number) => {
      w.__ft.push(t - last);
      last = t;
      if (w.__ftOn) requestAnimationFrame(tick);
    };
    requestAnimationFrame((t) => {
      last = t;
      requestAnimationFrame(tick);
    });
  });
  await act();
  return page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ftOn: boolean };
    w.__ftOn = false;
    return w.__ft;
  });
}

/**
 * The canvas pan/zoom gesture the `frame` metrics time (#742, #126): a warm-up drag pan and Ctrl+wheel zoom, then
 * the rAF intervals of one more of each. The canvas must be open on `page`.
 */
async function panZoomFrames(page: Page): Promise<number[]> {
  const box = (await page.getByTestId("canvas-space").boundingBox())!;
  const pan = () =>
    frameTimes(page, async () => {
      await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40);
      await page.mouse.down();
      for (let i = 0; i < 40; i++) await page.mouse.move(box.x + box.width - 40 - i * 6, box.y + box.height - 40 - i * 3);
      await page.mouse.up();
    });
  const zoom = () =>
    frameTimes(page, async () => {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down("Control");
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, i < 10 ? 4 : -4);
      await page.keyboard.up("Control");
    });
  await pan(); // warm-up
  await zoom();
  return [...(await pan()), ...(await zoom())];
}

/**
 * The developer's own dev server (#126): the demo copy's `npm run dev`, started before `inspa` and in its own
 * process group, so `inspa` attaches to it (zero config) and stopping `inspa` leaves it running (inspa-exit.spec.ts).
 * Resolves once Vite prints its local address.
 */
function startDevServer(cwd: string): Promise<ChildProcess> {
  const dev = spawn("npm", ["run", "dev"], {
    cwd,
    env: { ...process.env, BROWSER: "none", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    shell: isWindows,
    windowsHide: true,
  });
  let out = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the dev server did not start in 90s:\n${out}`)), 90_000);
    const onData = (buf: Buffer) => {
      out += buf.toString();
      // eslint-disable-next-line no-control-regex
      if (/Local:\s+http/.test(out.replace(/\u001b\[[0-9;]*m/g, ""))) {
        clearTimeout(timer);
        resolve(dev);
      }
    };
    dev.stdout!.on("data", onData);
    dev.stderr!.on("data", onData);
    dev.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the dev server exited (code ${code}):\n${out}`));
    });
  });
}

/** Stop the dev server and its whole group (npm → vite). */
async function stopDevServer(dev: ChildProcess): Promise<void> {
  await killTree(dev);
  if (isWindows || dev.pid === undefined) return;
  try {
    process.kill(-dev.pid, "SIGKILL");
  } catch {
    /* gone */
  }
}

/**
 * Installed before the canvas loads (#126): the epoch time of the first `inspa:ready` posted by a canvas screen's
 * frame (the app has loaded in that screen, with the overlay in it), as `window.__screenReadyAt`. The hidden frames
 * that read a page (`.ip-canvas-scan`) post it too and are not a screen.
 */
function screenReady() {
  if (window.top !== window) return;
  window.addEventListener("message", (e: MessageEvent) => {
    const w = window as unknown as { __screenReadyAt?: number };
    if (w.__screenReadyAt !== undefined || (e.data as { type?: string } | null)?.type !== "inspa:ready") return;
    const screens = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.ip-screen-frame"));
    if (screens.some((f) => f.contentWindow === e.source)) w.__screenReadyAt = Date.now();
  });
}

async function centre(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test("hover, select, Inspector preview, ⌘K and canvas pan/zoom stay within the speed budgets", async ({ browser, page }) => {
  // Up to `rounds` rounds of every metric.
  test.setTimeout(300_000 * rules.rounds);
  await page.setViewportSize({ width: 1440, height: 900 });
  const results: Result[] = [];
  /**
   * Measure the budget `key`: rounds of `sample`, each one's p95 (or `stat`: devToCanvas has too few samples for a
   * p95 and takes their median); the median of the rounds is judged.
   */
  const metric = async (key: string, sample: () => Promise<number[]>, stat: (values: number[]) => number = p95) => {
    const b = config.budgets[key]!;
    results.push(
      await measureMetric({ key, label: b.label, budget: b.p95, slack: b.slack, enforce: b.enforce }, async () => {
        const values = await sample();
        return { value: stat(values), samples: values.length };
      }),
    );
  };
  const frameLocator = page.frameLocator(APP_FRAME);
  const newInvoice = frameLocator.getByRole("button", { name: "New invoice" }).first();
  const exportBtn = frameLocator.getByRole("button", { name: "Export" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });

  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(newInvoice).toBeVisible({ timeout: 30_000 }));
  const appFrame = (await page.locator(APP_FRAME).elementHandle())!;
  const frame = (await appFrame.contentFrame())!;

  await test.step("hover highlight", async () => {
    const a = await centre(newInvoice);
    const b = await centre(exportBtn);
    // Counted across rounds (#4): WARMUP + SAMPLES is odd, so a per-round `i` would start round 2 on the
    // target round 1 ended on. That move goes nowhere, no hover is measured, and the poll times out.
    let moves = 0;
    await metric("hover", async () => {
      await clear(frame);
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const before = (await durations(frame, "inspa:hover")).length;
        const to = moves++ % 2 ? b : a;
        await page.mouse.move(to.x, to.y);
        await expect.poll(async () => (await durations(frame, "inspa:hover")).length, { timeout: 5_000 }).toBeGreaterThan(before);
      }
      return (await durations(frame, "inspa:hover")).slice(-SAMPLES);
    });
  });

  await test.step("select → Inspector filled", async () => {
    await selectInApp(page, newInvoice, "InvoicesPage.tsx");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toBeVisible({ timeout: 15_000 });
    await metric("select", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const target = i % 2 ? newInvoice : exportBtn;
        const nSel = (await marks(frame, "inspa:select")).length;
        const nFill = (await marks(page, "inspa:inspector-filled")).length;
        await target.click();
        const start = await nextMark(frame, "inspa:select", nSel);
        const end = await nextMark(page, "inspa:inspector-filled", nFill, start);
        out.push(end - start);
        // Let this selection's late re-renders (usage count, colours) land before the next click, so
        // none of them is taken for the next selection's "filled" (#794).
        await page.waitForTimeout(250);
      }
      return out.slice(-SAMPLES);
    });
  });

  await test.step("Inspector change → preview updated", async () => {
    // The select step left Export selected (the chip lives on the Prompt tab; we're on the Inspector).
    await newInvoice.click();
    const margin = panel.getByRole("textbox", { name: "Margin", exact: true });
    await expect(margin).toBeVisible({ timeout: 15_000 });
    await metric("preview", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const nChange = (await marks(page, "inspa:inspector-change")).length;
        const nPreview = (await marks(frame, "inspa:preview-applied")).length;
        await margin.fill(`${(i % 4) + 1}px`);
        await margin.press("Enter");
        const start = await nextMark(page, "inspa:inspector-change", nChange);
        const end = await nextMark(frame, "inspa:preview-applied", nPreview);
        out.push(end - start);
      }
      return out.slice(-SAMPLES);
    });
    // Leave the file alone: discard the pending preview.
    await page.keyboard.press("Escape");
  });

  await test.step("⌘K → palette shown", async () => {
    const dialog = page.getByRole("dialog");
    await metric("palette", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        await page.getByRole("tab", { name: "Design" }).focus();
        const nKey = (await marks(page, "inspa:palette-key")).length;
        const nShown = (await marks(page, "inspa:palette-shown")).length;
        await page.keyboard.press("ControlOrMeta+k");
        await expect(dialog.getByRole("combobox").or(dialog.getByRole("textbox")).first()).toBeVisible();
        const start = await nextMark(page, "inspa:palette-key", nKey);
        const end = await nextMark(page, "inspa:palette-shown", nShown);
        out.push(end - start);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
      return out.slice(-SAMPLES);
    });
  });

  await test.step("canvas pan/zoom frame time", async () => {
    await page.goto(baseUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await metric("frame", () => panZoomFrames(page));
  });

  // The two new budgets (#125, docs/architecture.md › Budgets), reported but not enforced until a baseline
  // says what the product does today. Both edit the file, so they come after the read-only metrics.
  const applyStyles = panel.getByRole("button", { name: "Apply styles" });
  const status = page.locator('.ip-status[role="status"][data-state]');
  /** Back to the editor with New invoice selected and the Design tab open (the canvas step left it). */
  const editorWithNewInvoice = async () => {
    await page.goto(new URL("/?view=editor", baseUrl).toString());
    await expectInApp(page, () => expect(newInvoice).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, newInvoice, "InvoicesPage.tsx");
    await page.getByRole("tab", { name: "Design" }).click();
    await expect(panel.getByRole("textbox", { name: "Margin", exact: true })).toBeVisible({ timeout: 15_000 });
  };
  /** Epoch time of the next `click` on `l`, read in the page (no Playwright round trip in the measurement). */
  const armClick = (l: Locator) =>
    l.evaluate((el) => {
      const w = window as unknown as { __clickAt?: number };
      delete w.__clickAt;
      el.addEventListener("click", () => (w.__clickAt = performance.timeOrigin + performance.now()), { capture: true, once: true });
    });
  const clickedAt = () => page.evaluate(() => (window as unknown as { __clickAt?: number }).__clickAt);

  // Direct edit written to the file (300 ms): the same Inspector margin change the preview step makes, applied with
  // Apply styles → the new text is on disk. The end is the file's mtime once its content has the new value (the
  // atomic write's rename keeps the time the bytes were written), so the poll's interval isn't in the reading.
  // Both clocks are the machine's wall clock: the page's timeOrigin + now() and the file system's mtime.
  await test.step("direct edit written to the file", async () => {
    const file = join(app, "src", "billing", "InvoicesPage.tsx");
    await editorWithNewInvoice();
    const margin = panel.getByRole("textbox", { name: "Margin", exact: true });
    let n = 0;
    await metric("written", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        // 1–4 px in turn, counted across rounds, so each value differs from the one already in the file.
        const px = `${(n++ % 4) + 1}px`;
        const before = readFileSync(file, "utf8");
        await expect(margin).toBeEditable({ timeout: 15_000 });
        await margin.fill(px);
        await margin.press("Enter");
        await expect(applyStyles).toBeEnabled();
        await armClick(applyStyles);
        await applyStyles.click();
        let end = 0;
        await expect
          .poll(
            () => {
              const now = readFileSync(file, "utf8");
              if (now === before || !now.includes(`"${px}`)) return false;
              end = statSync(file).mtimeMs;
              return true;
            },
            { timeout: 30_000, intervals: [5] },
          )
          .toBe(true);
        const start = await clickedAt();
        expect(start, "the click on Apply styles was seen in the page").toBeDefined();
        out.push(end - start!);
        // The step is recorded and the Inspector is clear before the next change.
        await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
        await expect(panel.getByTestId("inspector-pending")).toHaveText("No changes");
      }
      return out.slice(-SAMPLES);
    });
  });

  // First sign an agent is working (1 s): a prompt sent to the fake agent from the composer (Apply) → the run strip
  // above the dock is on screen. The strip is the one place a running edit is shown (packages/ui/src/RunStrip.tsx):
  // it appears as the run starts, before the agent's first progress line. A MutationObserver in the page sees it
  // added and takes the time on the next animation frame (the frame that shows it), like perfMarkNextFrame.
  await test.step("first sign an agent is working", async () => {
    const composer = page.getByLabel("Describe the change");
    const send = page.getByRole("button", { name: "Apply", exact: true });
    let n = 0;
    await metric("agentSign", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        await expect(page.getByTestId("run-strip")).toHaveCount(0, { timeout: 30_000 });
        // A different padding each time, so every run really changes the file. Agent only: not a direct write.
        await composer.fill(`- padding: ${(n++ % 4) + 1}px`);
        await expect(page.getByTestId("direct-chip")).toHaveCount(0);
        await expect(send).toBeEnabled();
        await page.evaluate(() => {
          const w = window as unknown as { __signAt?: number; __signObs?: MutationObserver };
          delete w.__signAt;
          w.__signObs?.disconnect();
          const seen = () => {
            if (w.__signAt !== undefined || !document.querySelector('[data-testid="run-strip"]')) return;
            w.__signObs?.disconnect();
            w.__signAt = 0;
            requestAnimationFrame(() => (w.__signAt = performance.timeOrigin + performance.now()));
          };
          w.__signObs = new MutationObserver(seen);
          w.__signObs.observe(document.body, { childList: true, subtree: true });
        });
        await armClick(send);
        await send.click();
        let end = 0;
        await expect
          .poll(async () => (end = (await page.evaluate(() => (window as unknown as { __signAt?: number }).__signAt)) ?? 0) > 0, { timeout: 10_000 })
          .toBe(true);
        const start = await clickedAt();
        expect(start, "the click on Apply was seen in the page").toBeDefined();
        out.push(end - start!);
        await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
      }
      return out.slice(-SAMPLES);
    });
  });

  // Edit overhead (#1372): what Inspa adds around the agent. Fake-agent edits through the real edit API
  // (the page stays open, so the app hot-reloads each one); each session step's `timing` says when the edit
  // was queued, when the agent started and finished and when the step was recorded. Last, because it edits a file.
  await test.step("edit overhead around the agent", async () => {
    const file = "src/billing/InvoiceTable.tsx";
    const line = readFileSync(join(app, file), "utf8").split(/\r?\n/).findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
    expect(line).toBeGreaterThan(0);
    const headers = { origin: new URL(baseUrl).origin };
    let edits = 0;
    await metric("editOverhead", async () => {
      const out: number[] = [];
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const res = await page.request.post(new URL("/api/edit", baseUrl).toString(), {
          headers,
          data: { selection: { src: `${file}:${line}:11`, component: "InvoiceTable" }, prompt: `- padding: ${++edits}px` },
        });
        expect(res.status(), await res.text()).toBe(200);
        const { session } = (await (await page.request.get(new URL("/api/session", baseUrl).toString())).json()) as {
          session: { steps: Array<{ timing?: { agentStartedMs: number; agentFinishedMs: number; doneMs: number } }> };
        };
        const t = session.steps.at(-1)!.timing!;
        out.push(t.doneMs - (t.agentFinishedMs - t.agentStartedMs));
      }
      return out.slice(-SAMPLES);
    });
  });

  // Pan and zoom with 40 screens at 60 fps (#126, docs/architecture.md › Budgets): its own `inspa` on its own copy of
  // the demo, seeded with 40 screens (e2e/canvas-screens.mjs, the canvas scripts/canvas-zoom-perf.mjs --screens 40
  // opens), each a live frame once the loading screen has gone; then the same gesture as `frame`. Not enforced yet.
  await test.step("canvas pan/zoom frame time with 40 screens", async () => {
    const dir = makeDemoCopy(".e2e-perf-40-");
    let child: ChildProcess | undefined;
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      seedWorkspace(dir, canvasWorkspace(MANY_SCREENS));
      const started = await startInspa(dir);
      child = started.child;
      await tab.goto(started.url);
      await expect(tab.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
      // Really 40 screens, each with a live frame that has loaded, before anything is timed.
      await expect(tab.getByTestId("canvas-screen")).toHaveCount(MANY_SCREENS);
      await expect(tab.getByTestId("canvas-loading")).toHaveCount(0, { timeout: 180_000 });
      await expect(tab.locator("iframe.ip-screen-frame")).toHaveCount(MANY_SCREENS);
      await expect(tab.locator("iframe.ip-screen-frame[data-loading]")).toHaveCount(0, { timeout: 60_000 });
      await metric("frame40", () => panZoomFrames(tab));
    } finally {
      await tab.close();
      if (child) await killTree(child);
      await removeDir(dir);
    }
  });

  // Running dev server to canvas ≤ 5 s (#126, docs/architecture.md › Budgets): the demo's dev server is already
  // running (the developer's own `npm run dev`); each sample starts `inspa` in that folder with no flags (it attaches,
  // the zero-config path) and opens the canvas in a fresh browser context, from spawning `inspa` until the first
  // screen's frame has loaded the app with the overlay (`inspa:ready` from that frame). Not enforced yet.
  await test.step("running dev server → canvas", async () => {
    const dir = makeDemoCopy(".e2e-perf-dev-");
    let dev: ChildProcess | undefined;
    let child: ChildProcess | undefined;
    try {
      seedWorkspace(dir);
      dev = await startDevServer(dir);
      await metric(
        "devToCanvas",
        async () => {
          const out: number[] = [];
          for (let i = 0; i < DEV_WARMUP + DEV_STARTS; i++) {
            const t0 = Date.now();
            const started = await startInspa(dir);
            child = started.child;
            expect(started.log(), "inspa attaches to the dev server that is already running").toMatch(/Attaching to your dev server at/);
            const tab = await browser.newPage();
            try {
              await tab.addInitScript(screenReady);
              await tab.goto(started.url);
              await tab.waitForFunction(() => (window as unknown as { __screenReadyAt?: number }).__screenReadyAt !== undefined, null, {
                timeout: 60_000,
              });
              out.push((await tab.evaluate(() => (window as unknown as { __screenReadyAt: number }).__screenReadyAt)) - t0);
            } finally {
              await tab.close();
            }
            await killTree(child);
            child = undefined;
          }
          return out.slice(-DEV_STARTS);
        },
        median,
      );
    } finally {
      if (child) await killTree(child);
      if (dev) await stopDevServer(dev);
      await removeDir(dir);
    }
  });

  // Every budget in the file was measured: a metric that is in the file and not in the run is a hole.
  expect(results.map((r) => r.key).sort()).toEqual(Object.keys(config.budgets).sort());
  await conclude("perf budgets (#742):", results, test.info());
});

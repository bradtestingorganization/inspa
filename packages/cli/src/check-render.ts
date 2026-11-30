/**
 * The render half of the check pass (#444, RN-11): after the agent writes, open the page the run was made on in the
 * screenshot browser, once the dev server has seen the write, screenshot it (kept under `.inspa/check/`, git-ignored)
 * and report what the page did: an uncaught error blocks (the agent is sent back once), a console error or a sideways
 * overflow is advice. A page that can't be opened says so in a non-blocking finding (core's check pass adds it); it
 * never fails a step.
 *
 * It is on every edit's critical path (a look before the step lands, and again after a retry), so it is kept cheap
 * (#885's editOverhead regression: two looks of ~1.25 s each, 800 ms of it a fixed wait): one browser stays open
 * between looks (closed after {@link IDLE_MS} without one, as the canvas shooter does), and the wait is for what it is
 * about, not a fixed time: the dev server's file watcher seeing the write (measured from the files' mtime, so time the
 * run already spent counts) and the page's first frames after it loads.
 */
import { mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sharedScreenshotBrowser, type CheckRenderer } from "@inspa/core";
import type { CheckFinding } from "@inspa/protocol";

/** The most a look waits, all waits together, for the app to show the write (ms). */
const SETTLE_MS = 800;
/** A write younger than this may not have reached the dev server's file watcher yet: the look waits out the rest (ms). */
const WATCH_MS = 150;
/** After load: the page's first frames, then this long for late errors (an effect, a lazy chunk) (ms). */
const QUIET_MS = 100;
/** The browser is closed after this long without a look (ms). */
const IDLE_MS = 60_000;

type Browser = Awaited<ReturnType<ReturnType<typeof sharedScreenshotBrowser>["launch"]>>;

/** The browser looks share; launched on the first look, closed when idle (or when it fails). */
let warm: Promise<Browser> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let busy = 0;

async function closeWarm(): Promise<void> {
  if (idle) clearTimeout(idle);
  idle = undefined;
  const b = warm;
  warm = undefined;
  if (b) await (await b.catch(() => undefined))?.close().catch(() => undefined);
}

/** Close the check pass's browser now (tests; the idle timer does it otherwise, and never keeps the process up). */
export function closeCheckRenderBrowser(): Promise<void> {
  return closeWarm();
}

/** How long ago the newest of `files` was written (ms); Infinity when none can be read. */
async function sinceLastWrite(root: string, files: readonly string[]): Promise<number> {
  let newest = 0;
  await Promise.all(
    files.map(async (f) => {
      const s = await stat(resolve(root, f)).catch(() => undefined);
      if (s && s.mtimeMs > newest) newest = s.mtimeMs;
    }),
  );
  return newest ? Date.now() - newest : Number.POSITIVE_INFINITY;
}

/** Null when no screenshot browser is ready (nothing is downloaded or started for a check). */
export function pageRenderer(root: string, pageUrl: string, frame: string): CheckRenderer | undefined {
  const browser = sharedScreenshotBrowser();
  if (browser.getStatus().state !== "ready") return undefined;
  return {
    async render(input) {
      if (idle) clearTimeout(idle);
      idle = undefined;
      busy++;
      const started = Date.now();
      try {
        warm ??= browser.launch();
        const b = await warm.catch((e: unknown) => {
          warm = undefined;
          throw e;
        });
        // The dev server serves the write once its watcher has seen it: wait out what is left of that (the page opens meanwhile).
        const opening = b.newPage({ viewport: { width: 1280, height: 800 } });
        opening.catch(() => undefined); // awaited below; not an unhandled rejection while the wait runs
        const age = await sinceLastWrite(root, input.files);
        if (age < WATCH_MS) await new Promise((r) => setTimeout(r, WATCH_MS - age));
        const page = await opening;
        try {
          const findings: CheckFinding[] = [];
          page.on("pageerror", (e) =>
            findings.push({ kind: "console", message: `Uncaught error: ${String(e.message).split("\n")[0]}`.slice(0, 200), frame, blocking: true }),
          );
          page.on("console", (m) => {
            if (m.type() === "error")
              findings.push({ kind: "console", message: `Console error: ${m.text().split("\n")[0]}`.slice(0, 200), frame, blocking: false });
          });
          await page.goto(pageUrl, { waitUntil: "load" });
          // Two frames (the app's first render), then a short quiet time; never past the whole wait's cap.
          await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
          const left = SETTLE_MS - (Date.now() - started);
          if (left > 0) await page.waitForTimeout(Math.min(QUIET_MS, left));
          if (await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")) {
            findings.push({ kind: "overflow", message: "The page now scrolls sideways at 1280 px.", frame, blocking: false });
          }
          const rel = join(".inspa", "check", `${Date.now().toString(36)}-${input.attempt}.png`);
          await mkdir(join(root, ".inspa", "check"), { recursive: true });
          await page.screenshot({ path: join(root, rel), fullPage: false });
          return { shots: [{ frame, size: "1280×800", path: rel.split("\\").join("/") }], findings: findings.slice(0, 10) };
        } finally {
          await page.close().catch(() => undefined);
        }
      } catch (e) {
        // A crashed page or browser: the next look starts a new one.
        await closeWarm();
        throw e;
      } finally {
        busy--;
        if (!busy && warm) {
          idle = setTimeout(() => void closeWarm(), IDLE_MS);
          idle.unref?.();
        }
      }
    },
  };
}

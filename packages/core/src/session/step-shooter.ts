/**
 * The step shooter (#1369): the screenshotter behind a change's before / after shots
 * (./shots.ts). Unlike the handoff's screenshotter, which launches a browser per call, it keeps
 * one headless browser and one page open, so:
 *
 * - the **before** shot of an edit is a screenshot of a page that is already showing the app (the
 *   page hot-reloads like the designer's own frame), with no launch and no navigation: it is on
 *   disk well before an agent writes its first file;
 * - the **after** shot loads the page again (`fresh`), which is what "after hot reload settles"
 *   means for a page of the dev server, and leaves it warm for the next edit's before.
 *
 * A request names the conditions the change was made in: the viewport of the designer's frame
 * and the theme forced in it (the route, with its data state, is in the URL). The element
 * close-up keeps `pad` px of the page around the element's box.
 *
 * The browser is the shared screenshot browser (#184); it closes after `idleMs` without a shot.
 * Everything goes through injectable {@link StepShooterDeps}, so the order of page calls is
 * unit-tested without a browser.
 */
import type { ScreenshotRequest, Screenshotter } from "../handoff.js";
import { sharedScreenshotBrowser } from "../screenshot-browser.js";

/** The protocol version the overlay expects on `inspa:*` messages. */
const PROTOCOL_VERSION = 1;

/** The viewport a step is shot at when the request names none. */
export const DEFAULT_SHOT_VIEWPORT = { width: 1280, height: 800 } as const;

/** A rectangle in page (document) coordinates. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The slice of a Playwright `Page` the shooter uses (stubbed in tests). */
export interface StepShotPage {
  setViewportSize(size: { width: number; height: number }): Promise<unknown>;
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", opts: { timeout: number }): Promise<unknown>;
  /** A string script: this package has no DOM types. */
  evaluate(script: string): Promise<unknown>;
  screenshot(opts: { path: string; fullPage: true; clip?: PageRect }): Promise<unknown>;
}

export interface StepShooterDeps {
  /** Open a browser with one page. Rejects when there is no screenshot browser. */
  open(): Promise<{ page: StepShotPage; close(): Promise<void> }>;
}

export interface StepShooter {
  /** Take `requests` in order, one page for all of them. */
  shoot: Screenshotter;
  /** Open the page at these conditions now, so the next before shot needs no navigation. Never throws. */
  warm(req: Pick<ScreenshotRequest, "url" | "viewport" | "theme">): Promise<void>;
  close(): Promise<void>;
}

/**
 * The script that finds the element's box, padded and clamped to the page: `null` when the
 * selector matches nothing visible. Exported for the unit test.
 */
export function elementClipScript(selector: string, pad: number): string {
  return `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  if (r.width <= 0 || r.height <= 0 || cs.visibility === "hidden" || cs.display === "none") return null;
  const root = document.documentElement;
  const pageW = Math.max(root.scrollWidth, root.clientWidth);
  const pageH = Math.max(root.scrollHeight, root.clientHeight);
  const pad = ${Number.isFinite(pad) && pad > 0 ? Math.round(pad) : 0};
  const x0 = Math.max(0, Math.floor(r.left + window.scrollX - pad));
  const y0 = Math.max(0, Math.floor(r.top + window.scrollY - pad));
  const x1 = Math.min(pageW, Math.ceil(r.right + window.scrollX + pad));
  const y1 = Math.min(pageH, Math.ceil(r.bottom + window.scrollY + pad));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
})()`;
}

function isRect(v: unknown): v is PageRect {
  const r = v as Partial<PageRect> | null;
  return !!r && [r.x, r.y, r.width, r.height].every((n) => typeof n === "number" && Number.isFinite(n)) && r.width! > 0 && r.height! > 0;
}

/** Real deps: one page of the shared screenshot browser (Edge → Chrome → Playwright's Chromium). */
export function playwrightStepDeps(): StepShooterDeps {
  return {
    async open() {
      const browser = await sharedScreenshotBrowser().launch();
      try {
        const page = await browser.newPage({ viewport: { ...DEFAULT_SHOT_VIEWPORT } });
        return { page: page as unknown as StepShotPage, close: () => browser.close() };
      } catch (e) {
        await browser.close().catch(() => undefined);
        throw e;
      }
    },
  };
}

export function createStepShooter(deps: StepShooterDeps = playwrightStepDeps(), idleMs = 5 * 60_000): StepShooter {
  let opened: Promise<{ page: StepShotPage; close(): Promise<void> }> | undefined;
  /** What the open page shows: URL, viewport and theme of its last load. */
  let loaded: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const close = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const o = opened;
    opened = undefined;
    loaded = undefined;
    if (o) await (await o.catch(() => undefined))?.close().catch(() => undefined);
  };

  /** One at a time: there is one page. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  const session = async <T>(fn: (page: StepShotPage) => Promise<T>): Promise<T> => {
    if (timer) clearTimeout(timer);
    try {
      opened ??= deps.open();
      const { page } = await opened;
      return await fn(page);
    } catch (e) {
      await close(); // a crashed page or browser: start over on the next shot
      throw e;
    } finally {
      timer = setTimeout(() => void close(), idleMs);
      timer.unref?.();
    }
  };

  /** Show `req`'s page: nothing to do when the open page already shows it, unless `fresh`. */
  const show = async (page: StepShotPage, req: Pick<ScreenshotRequest, "url" | "viewport" | "theme" | "fresh">) => {
    const viewport = req.viewport ?? DEFAULT_SHOT_VIEWPORT;
    const key = JSON.stringify([req.url, viewport.width, viewport.height, req.theme ?? null]);
    if (!req.fresh && loaded === key) return;
    loaded = undefined;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(req.url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    if (req.theme) {
      // The overlay answers its own window when it isn't framed (as the canvas shots do, #415).
      const msg = JSON.stringify({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: req.theme });
      await page.evaluate(`window.postMessage(${msg}, "*")`);
      await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    }
    loaded = key;
  };

  const shoot: Screenshotter = (requests) =>
    serial(() =>
      session(async (page) => {
        const written: string[] = [];
        for (const req of requests) {
          await show(page, req);
          if (!req.elementOnly) {
            await page.screenshot({ path: req.pageFile, fullPage: true });
            written.push(req.pageFile);
          }
          if (req.selector && req.elementFile) {
            // The element may not exist on one of the sides; the page shot still shows the screen.
            const clip = await page.evaluate(elementClipScript(req.selector, req.pad ?? 0)).catch(() => null);
            if (!isRect(clip)) continue;
            await page.screenshot({ path: req.elementFile, fullPage: true, clip });
            written.push(req.elementFile);
          }
        }
        return written;
      }),
    );

  return {
    shoot,
    warm: (req) => serial(() => session((page) => show(page, req))).catch(() => undefined),
    close,
  };
}

let shared: StepShooter | undefined;

/** The process-wide step shooter used by the default step shots. */
export function sharedStepShooter(): StepShooter {
  return (shared ??= createStepShooter());
}

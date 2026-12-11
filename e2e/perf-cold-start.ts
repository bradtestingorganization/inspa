// The first frame on a COLD start (#1454; master doc › E14-System › SY-6 "first frame after opening Ledgerly: 1.5 s",
// E03-Canvas › SH-6 "a skeleton appears at 300 ms if it hasn't"), for perf.spec.ts's `firstFrameCold` and
// `whiteBoxCold` rows. The warm `firstFrame` row opens the demo that its test's `inspa` has already served for minutes
// (Vite's dependency cache and transforms warm, the daemon's snapshot tiles rendered, one saved `/` screen), so the
// path a new user hits never ran there: audit #1417 saw every frame body stay a white box for 6+ s on a fresh start
// (bug #1419) while `firstFrame` passed. Here each open is the first one ever:
//   - a fresh copy of examples/ledgerly (makeDemoCopy skips node_modules, so the copy has no `node_modules/.vite`:
//     Vite's cacheDir is the nearest package's node_modules/.vite, the copy's own; checked, not assumed),
//   - no saved canvas (the first run lays the canvas out from routes, #1374, as a new user's first open does),
//   - a fresh `inspa` (daemon and dev server) started for that open, the tab opened as soon as it prints its URL.
// From the tab's navigation start (the page's clock): `shown` is when the canvas the open settles on first showed
// content (a snapshot tile whose picture has loaded, or a live app that has loaded), to the animation frame after; a
// first open re-lays the canvas from routes, so content that a later layout replaces does not count. `whiteBox` is
// the longest stretch with frames on the canvas and none showing content or a skeleton: the white box SH-6 forbids.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

/** The most a cold open is waited for. A canvas with no content by then is recorded at this cap (and logged so). */
export const COLD_CAP_MS = 20_000;
/** The canvas has settled once it has kept showing content, with no frame added or changing tier, this long. */
const SETTLE_MS = 500;

/** What the probe keeps in the page, ms from the tab's navigation start. */
interface Probe {
  /** The first frame body on the canvas. */
  frame?: number;
  /** The first skeleton in a frame body. */
  skeleton?: number;
  /** When the canvas last went from no frame showing content to one showing it, and the frame after (`shown`). */
  content?: number;
  shown?: number;
  kind?: string;
  /** Whether a frame body shows content now, and the last time the frames or their tiers changed. */
  showing: boolean;
  changed: number;
  /** The longest stretch with frames on the canvas and none showing content or a skeleton, and when the current began. */
  whiteMax: number;
  bareSince?: number;
  /** Each change of the frames' tiers (`snapshot,block@979`), for the log. */
  tiers: string[];
}

export interface ColdOpen {
  /** navigation start → the frame after the settled canvas first showed content; COLD_CAP_MS when it never did. */
  shown: number;
  /** The longest time frames were on the canvas with none showing content or a skeleton (SH-6: never a white box). */
  whiteBox: number;
  frame?: number;
  skeleton?: number;
  content?: number;
  /** What showed: `snapshot` (a tile that has loaded) or `live` (an app that has loaded). */
  kind?: string;
  tiers: string[];
  /** Spawning `inspa` → its URL printed, ms (in neither row; printed so a slow start is not mistaken for the editor). */
  startMs: number;
  frames: number;
}

/**
 * Installed before the editor loads. A capture `load` listener on the document sees each snapshot <img> and live
 * <iframe> load (load does not bubble, capture does); a MutationObserver sees frames, tiers and skeletons change. A
 * far-zoom block (a white box with a name, SH-3 under 15%) is not content: on a first open the canvas is fitted, and
 * the white box #1419 is about is what a snapshot tile shows before its picture arrives.
 */
function coldProbe() {
  if (window.top !== window) return;
  const c: Probe = { showing: false, changed: 0, whiteMax: 0, tiers: [] };
  (window as unknown as { __cold: Probe }).__cold = c;
  const BODY = '[data-testid="editor-frame-body"]';
  const SKELETON = `[data-testid="editor-frame-skeleton"], ${BODY} .k-skel`;
  const contentKind = () => {
    if (document.querySelector(`${BODY} iframe.ed-app[data-loaded]`)) return "live";
    for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img[data-testid="editor-snapshot"]'))) {
      if (img.complete && img.naturalWidth > 0 && img.style.display !== "none") return "snapshot";
    }
    return undefined;
  };
  const look = () => {
    const now = performance.now();
    const bodies = Array.from(document.querySelectorAll(BODY));
    const tiers = bodies.map((b) => b.getAttribute("data-detail") ?? "?").join(",");
    if (tiers && c.tiers[c.tiers.length - 1]?.split("@")[0] !== tiers) {
      c.tiers.push(`${tiers}@${Math.round(now)}`);
      c.changed = now;
    }
    if (bodies.length && c.frame === undefined) c.frame = now;
    const skeleton = !!document.querySelector(SKELETON);
    if (skeleton && c.skeleton === undefined) c.skeleton = now;
    const kind = contentKind();
    if (kind && !c.showing) {
      c.content = now;
      c.kind = kind;
      c.shown = undefined;
      requestAnimationFrame(() => {
        if (c.content === now) c.shown = performance.now();
      });
    }
    c.showing = !!kind;
    if (!kind) c.shown = undefined;
    const bare = bodies.length > 0 && !kind && !skeleton;
    if (bare && c.bareSince === undefined) c.bareSince = now;
    if (!bare && c.bareSince !== undefined) {
      c.whiteMax = Math.max(c.whiteMax, now - c.bareSince);
      c.bareSince = undefined;
    }
  };
  (window as unknown as { __coldLook: () => void }).__coldLook = look;
  document.addEventListener("load", look, true);
  new MutationObserver(look).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-loaded", "data-detail", "src", "style"],
  });
}

/** One cold open: a fresh demo copy and `inspa`, the editor opened in a new tab; everything removed after. */
export async function coldOpen(browser: Browser): Promise<ColdOpen> {
  const dir = makeDemoCopy(".e2e-perf-cold-");
  let child: Awaited<ReturnType<typeof startInspa>>["child"] | undefined;
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    if (existsSync(join(dir, "node_modules", ".vite"))) throw new Error(`${dir} has a Vite cache: not a cold start`);
    if (existsSync(join(dir, ".inspa"))) throw new Error(`${dir} has inspa state: not a first open`);
    const t0 = Date.now();
    // As a new user's `inspa` starts: its screenshot browser on (the e2e default turns it off, #977), since the snapshot
    // tiles a first open shows are that browser's shots.
    const started = await startInspa(dir, {}, { screenshots: true });
    child = started.child;
    const startMs = Date.now() - t0;
    await tab.addInitScript(coldProbe);
    await tab.goto(new URL("/", started.url).toString());
    const settled = (ms: number) => {
      const w = window as unknown as { __cold: Probe; __coldLook: () => void };
      w.__coldLook();
      const c = w.__cold;
      return c.showing && c.shown !== undefined && performance.now() - Math.max(c.changed, c.content ?? 0) >= ms;
    };
    const inTime = await tab
      .waitForFunction(settled, SETTLE_MS, { timeout: COLD_CAP_MS, polling: 50 })
      .then(() => true)
      .catch(() => false);
    const c = await tab.evaluate(() => {
      const w = window as unknown as { __cold: Probe; __coldLook: () => void };
      w.__coldLook();
      const p = w.__cold;
      // A stretch still bare when the wait ended counts up to now.
      const whiteMax = p.bareSince === undefined ? p.whiteMax : Math.max(p.whiteMax, performance.now() - p.bareSince);
      return { ...p, whiteMax };
    });
    const frames = await tab.locator('[data-testid="editor-frame-body"]').count();
    // The readings are in the page's clock from navigation start; the stretch counts the time before the cap only.
    const shown = inTime && c.shown !== undefined ? c.shown : COLD_CAP_MS;
    const whiteBox = c.frame === undefined ? COLD_CAP_MS : Math.min(c.whiteMax, COLD_CAP_MS);
    return {
      shown: Math.round(shown),
      whiteBox: Math.round(whiteBox),
      frame: c.frame,
      skeleton: c.skeleton,
      content: c.content,
      kind: c.kind,
      tiers: c.tiers,
      startMs,
      frames,
    };
  } finally {
    await tab.close();
    if (child) await killTree(child);
    await removeDir(dir);
  }
}

/** One line per open for the perf log. */
export function coldLine(i: number, o: ColdOpen): string {
  const at = (t?: number) => (t === undefined ? "-" : `${Math.round(t)}`);
  const capped = o.shown >= COLD_CAP_MS ? ` (the canvas showed no content in ${COLD_CAP_MS} ms: recorded at the cap)` : "";
  return `firstFrameCold open ${i}: inspa up in ${o.startMs} ms; ${o.frames} frame(s); frame ${at(o.frame)}, skeleton ${at(o.skeleton)}, content ${at(o.content)} (${o.kind ?? "none"}), shown ${o.shown} ms; longest white box ${o.whiteBox} ms; tiers ${o.tiers.join(" ")}${capped}`;
}

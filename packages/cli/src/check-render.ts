/**
 * The render half of the check pass (#444, RN-11): after the agent writes, open the page the run was made on in the
 * screenshot browser, once the dev server has seen the write, screenshot it (kept under `.inspa/check/`, git-ignored)
 * and report what the page did: an uncaught error blocks (the agent is sent back once), a console error or a sideways
 * overflow is advice. A page that can't be opened says so in a non-blocking finding (core's check pass adds it); it
 * never fails a step.
 *
 * The page is rendered at every size the canvas shows it in (RN-11 › Render; {@link checkViews}): the run's own frame
 * first, then the other canvas frames on the same route (their size, theme and scheme), at most {@link MAX_CHECK_VIEWS},
 * all at once in their own pages of the one browser. Each size is one screenshot on the step. The frame's states too
 * (RN-11 › Render: "in the states … on the canvas"): the one the run's frame shows and its other states on the canvas,
 * which the edit request names (`view.state`, `view.states`), and a canvas frame's state from its route's
 * `__inspa_state`; each is the page with that parameter, which the proxy answers from the state's fixtures. And the
 * screens Used on (IN-11) names (`view.usedOn`, the other canvas screens the edited component is on): each its own
 * page, its shot and findings named by its route. And the frame's pinned states (`pin-…`, FR-10) the request names: the
 * page on the pin's recipe route over its base state, with the recipe replayed by the overlay before the shot (as the
 * canvas shots do); a replay that fails is advice, never a failed step.
 *
 * A layout shift outside the selection (RN-11 › Look, {@link layoutShift}): with `baseline`, the run's own frame is
 * also looked at when the edit starts, off the critical path, and its element boxes are kept if nothing was written
 * before it finished. The step's look at that frame compares its boxes with them; a shift over 2% of the frame is advice
 * (non-blocking until it is measured across real apps: async data can make two looks differ). A baseline still running
 * when the step is looked at is not waited for: that look has no layout check.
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
import { PROTOCOL_VERSION, type CheckFinding, type CheckShot, type StateRecipe } from "@inspa/protocol";
import { FRAME_STATE_PARAM } from "@inspa/protocol/overlay/constants";
import { OVERLAY_SCRIPT } from "./mcp/tools/page-errors.js";
import { LAYOUT_SCRIPT, LAYOUT_SHIFT_SHARE, type LayoutCapture, layoutShift, layoutShiftMessage } from "./layout-shift.js";
import { type ReplayAnswer, replayRecipe } from "./pinned-state.js";

/** The most a look waits, all waits together, for the app to show the write (ms). */
const SETTLE_MS = 800;
/** A write younger than this may not have reached the dev server's file watcher yet: the look waits out the rest (ms). */
const WATCH_MS = 150;
/** After load: the page's first frames, then this long for late errors (an effect, a lazy chunk) (ms). */
const QUIET_MS = 100;
/** The browser is closed after this long without a look (ms). */
const IDLE_MS = 60_000;
/** A pinned state's page: the most it waits for the app's data before the replay, and for the overlay's answer (ms). */
const PIN_IDLE_MS = 1_000;
const PIN_REPLAY_MS = 1_500;

/** The baseline's wait for the app's data before its boxes are read (ms; it is off the critical path). */
const BASELINE_IDLE_MS = 1_500;

/** The most frame sizes one look renders (the budget: RN-11 says under 4 s a step; the views render in parallel). */
export const MAX_CHECK_VIEWS = 4;

/**
 * One way the canvas shows the frame: its size in CSS px, the theme and colour scheme forced in it, and the frame state
 * it shows (a fixture state id, `empty`; none for the app's own data).
 */
export interface CheckView {
  width: number;
  height: number;
  theme?: string | null;
  scheme?: "light" | "dark" | null;
  state?: string | null;
  /** A pinned state's recipe (`state` is its `pin-…` id): the page is its route over its base state, then replayed. */
  recipe?: StateRecipe;
  /**
   * Another screen to render instead of the run's own page: a route Used on (IN-11) names, a same-origin path. Its shot
   * and findings carry this route as their frame.
   */
  route?: string;
}

/** The views a look keeps for screens Used on (IN-11) names before the run's frame's other states and sizes. */
export const USED_ON_SLOTS = 2;

/** A fixture state id (as the proxy serves them); a pinned state (`pin-…`) is not one: it needs its recipe replayed. */
const FIXTURE_STATE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const fixtureState = (s: string | null | undefined): string | undefined => (s && FIXTURE_STATE_RE.test(s) && !s.startsWith("pin-") ? s : undefined);

/**
 * A canvas frame's route, compared without its origin, trailing slash, hash or state parameter, and the state that
 * parameter names (`/invoices?__inspa_state=empty` is `/invoices` in `empty`).
 */
function routeParts(route: string | undefined): { key: string; state?: string } {
  try {
    const u = new URL(route || "/", "http://x");
    const state = fixtureState(u.searchParams.get(FRAME_STATE_PARAM));
    u.searchParams.delete(FRAME_STATE_PARAM);
    return { key: (u.pathname.replace(/\/+$/, "") || "/") + u.search, ...(state ? { state } : {}) };
  } catch {
    return { key: route ?? "/" };
  }
}

/**
 * The page of another screen (`route`, a same-origin path) on the app `pageUrl` is served from; `pageUrl` itself when
 * the route would leave its origin.
 */
export function screenUrl(pageUrl: string, route: string): string {
  try {
    const u = new URL(route, pageUrl);
    return u.origin === new URL(pageUrl).origin ? u.toString() : pageUrl;
  } catch {
    return pageUrl;
  }
}

/** `pageUrl` showing `state` (the `__inspa_state` parameter set), or the app's own data (the parameter removed). */
export function stateUrl(pageUrl: string, state: string | null | undefined): string {
  try {
    const u = new URL(pageUrl);
    if (!state && !u.searchParams.has(FRAME_STATE_PARAM)) return pageUrl;
    u.searchParams.delete(FRAME_STATE_PARAM);
    if (state) u.searchParams.set(FRAME_STATE_PARAM, state);
    return u.toString();
  } catch {
    return pageUrl;
  }
}

/**
 * The views a look renders the touched frame in (RN-11: "the frames the step touched, in the states and sizes on the
 * canvas"): the frame the run was made on first (`view`, else 1280×800), in the state it shows (`states.state`, else
 * its route's state parameter); then that frame in each of its other states on the canvas (`states.states`); then
 * every other canvas frame showing the same route in a different size, theme, scheme or state (`canvas`: the frame
 * snapshots' table, newest first). Each once, at most {@link MAX_CHECK_VIEWS}. A pinned state the request names
 * (`pin-…`) is kept only when `states.pins` holds its recipe (the canvas workspace's pin), and carries it.
 *
 * Plus any screen Used on (IN-11) names (`states.usedOn`, the routes of the other canvas screens the edited component
 * is on): each other route once, at the size, theme, scheme and state of its newest canvas frame, else at the run's
 * frame size. Order: the run's own frame, then up to {@link USED_ON_SLOTS} Used on screens, then the frame's other
 * states and sizes, then the remaining Used on screens.
 */
export function checkViews(
  view: CheckView | undefined,
  route: string | undefined,
  canvas: readonly (CheckView & { route: string })[] = [],
  states: { state?: string; states?: readonly string[]; usedOn?: readonly string[]; pins?: ReadonlyMap<string, StateRecipe> } = {},
): CheckView[] {
  const own = routeParts(route);
  const base: CheckView = view ?? { width: 1280, height: 800 };
  // A state the request names: a fixture state, or a pin whose recipe was found (it rides on the view).
  const named = (s: string | null | undefined): Pick<CheckView, "state" | "recipe"> | undefined => {
    const fx = fixtureState(s);
    if (fx) return { state: fx };
    const recipe = s && s.startsWith("pin-") ? states.pins?.get(s) : undefined;
    return recipe && s ? { state: s, recipe } : undefined;
  };
  const ownState = named(states.state ?? base.state) ?? (own.state ? { state: own.state } : undefined);
  const frame: CheckView[] = [];
  const key = (v: CheckView) => JSON.stringify([v.route ?? null, v.width, v.height, v.theme ?? null, v.scheme ?? null, v.state ?? null]);
  const seen = new Set<string>();
  const add = (list: CheckView[], v: CheckView) => {
    if (seen.has(key(v))) return;
    seen.add(key(v));
    list.push(v);
  };
  const size: CheckView = { ...base };
  delete size.state;
  delete size.recipe;
  delete size.route;
  add(frame, { ...size, ...ownState });
  for (const s of states.states ?? []) {
    const st = named(s);
    if (st) add(frame, { ...size, ...st });
  }
  for (const f of canvas) {
    const at = routeParts(f.route);
    if (at.key !== own.key) continue;
    const st = fixtureState(f.state) ?? at.state;
    add(frame, {
      width: f.width,
      height: f.height,
      ...(f.theme ? { theme: f.theme } : {}),
      ...(f.scheme ? { scheme: f.scheme } : {}),
      ...(st ? { state: st } : {}),
    });
  }
  // Used on (IN-11): each other screen once, as the canvas shows it (its newest frame on that route), else at the run's size.
  const used: CheckView[] = [];
  const usedKeys = new Set<string>([own.key]);
  for (const r of states.usedOn ?? []) {
    const at = routeParts(r);
    if (usedKeys.has(at.key)) continue;
    usedKeys.add(at.key);
    const f = canvas.find((c) => routeParts(c.route).key === at.key);
    const st = (f && fixtureState(f.state)) ?? at.state;
    const shown: CheckView = f
      ? { width: f.width, height: f.height, ...(f.theme ? { theme: f.theme } : {}), ...(f.scheme ? { scheme: f.scheme } : {}) }
      : { ...size };
    add(used, { ...shown, route: at.key, ...(st ? { state: st } : {}) });
  }
  // The run's own frame, then up to USED_ON_SLOTS Used on screens (so its states can't crowd them out), then the frame's
  // other states and sizes, then any Used on screens left; at most MAX_CHECK_VIEWS.
  return [frame[0]!, ...used.slice(0, USED_ON_SLOTS), ...frame.slice(1), ...used.slice(USED_ON_SLOTS)].slice(0, MAX_CHECK_VIEWS);
}

/** `390×844`, `1280×800 · dark` (the state is the shot's own field). */
const sizeLabel = (v: CheckView) => [`${v.width}×${v.height}`, v.theme, v.scheme === "dark" ? "dark" : undefined].filter(Boolean).join(" · ");

type Browser = Awaited<ReturnType<ReturnType<typeof sharedScreenshotBrowser>["launch"]>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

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

/** The overlay's text as one finding line: its first line, at most 200 characters. */
export function overlayLine(text: string): string {
  const first =
    text
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim() ?? "";
  const line = first.replace(/\s+/g, " ") || "the error overlay is showing";
  return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

/** One size of one look: load the page in `page` (already at the view's size), screenshot it, report what it did. */
async function lookAt(
  page: Page,
  at: { root: string; pageUrl: string; frame: string; view: CheckView; started: number; file: string; baseline?: LayoutCapture },
): Promise<{ shot: CheckShot; findings: CheckFinding[] }> {
  const { frame, view } = at;
  try {
    const findings: CheckFinding[] = [];
    page.on("pageerror", (e) =>
      findings.push({ kind: "console", message: `Uncaught error: ${String(e.message).split("\n")[0]}`.slice(0, 200), frame, blocking: true }),
    );
    page.on("console", (m) => {
      if (m.type() === "error") findings.push({ kind: "console", message: `Console error: ${m.text().split("\n")[0]}`.slice(0, 200), frame, blocking: false });
    });
    if (view.scheme) await page.emulateMedia({ colorScheme: view.scheme });
    const { recipe } = view;
    // A pinned state (FR-10): its recipe's route over its base state, as the canvas shoots it.
    await page.goto(recipe ? stateUrl(screenUrl(at.pageUrl, recipe.route), recipe.state) : stateUrl(at.pageUrl, view.state), { waitUntil: "load" });
    if (view.theme) {
      // The overlay answers its own window when not framed (as the canvas shots force a frame's theme).
      const msg = JSON.stringify({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: view.theme });
      await page.evaluate(`window.postMessage(${msg}, "*")`);
    }
    // Two frames (the app's first render), then a short quiet time; never past the whole wait's cap.
    const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))";
    await page.evaluate(frames);
    if (recipe) {
      // The recipe's clicks need the app's data on the page: a short, capped wait for it, then the replay.
      await page.waitForLoadState("networkidle", { timeout: PIN_IDLE_MS }).catch(() => undefined);
      // A replay that throws (a step whose click reloads the page, say) is the pin's problem, never the look's.
      const answer = await replayRecipe(page, recipe, PIN_REPLAY_MS).catch(
        (e: unknown): ReplayAnswer => ({ ok: false, reason: String(e instanceof Error ? e.message : e).split("\n")[0] }),
      );
      if (!answer.ok) {
        // The overlay waits up to 4 s for a step's target; the check's budget can't, so a gone target reads as "not in time".
        const why = answer.noAnswer
          ? `not done in ${PIN_REPLAY_MS / 1000} s`
          : `${answer.reason ?? "it failed"}${typeof answer.step === "number" ? ` at step ${answer.step + 1}` : ""}`;
        findings.push({ kind: "console", message: `Couldn't put the pinned state "${view.state}" back (${why}).`.slice(0, 200), frame, blocking: false });
      }
      await page.evaluate(frames);
    }
    const left = SETTLE_MS - (Date.now() - at.started);
    if (left > 0) await page.waitForTimeout(Math.min(QUIET_MS, left));
    // QH-1 (#1143): the dev server's error overlay (Vite's or Next's) is a build that broke: it blocks, with its first line.
    const overlay = (await page.evaluate(OVERLAY_SCRIPT).catch(() => null)) as string | null;
    if (overlay) findings.push({ kind: "console", message: `Build error: ${overlayLine(overlay)}`, frame, blocking: true });
    if (await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")) {
      findings.push({ kind: "overflow", message: `The page now scrolls sideways at ${view.width} px.`, frame, blocking: false });
    }
    const rel = join(".inspa", "check", at.file);
    await page.screenshot({ path: join(at.root, rel), fullPage: false });
    if (at.baseline) {
      // RN-11 › Look: a layout shift outside the selection, against the frame as it was before the step (advice).
      const now = (await page.evaluate(`(${LAYOUT_SCRIPT})([])`).catch(() => undefined)) as LayoutCapture | undefined;
      const shift = now && layoutShift(at.baseline, now);
      if (shift && shift.share > LAYOUT_SHIFT_SHARE) findings.push({ kind: "layout-shift", message: layoutShiftMessage(shift), frame, blocking: false });
    }
    return { shot: { frame, ...(view.state ? { state: view.state } : {}), size: sizeLabel(view), path: rel.split("\\").join("/") }, findings };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** What the baseline of a layout shift needs: the selection's selectors, and whether anything was written meanwhile. */
export interface LayoutBaselineOptions {
  /** The selected elements' CSS selectors (the selection and any others selected with it). */
  selectors: readonly string[];
  /**
   * True when the project's files changed since the edit started (the agent wrote, or someone saved): a baseline that
   * finished then may already show the step, so it is not kept.
   */
  dirty: () => Promise<boolean>;
}

/**
 * The baseline look ({@link pageRenderer}'s `baseline`): the run's own frame as it is now, its element boxes and the
 * selection's place among them. Undefined when it can't be trusted (the selection isn't on the page, or the files
 * changed before it finished) or anything fails: a baseline never fails a look, and never closes the shared browser.
 */
async function takeBaseline(
  launch: () => Promise<Browser>,
  pageUrl: string,
  view: CheckView,
  selectors: readonly string[],
  dirty: () => Promise<boolean>,
): Promise<LayoutCapture | undefined> {
  if (idle) clearTimeout(idle);
  idle = undefined;
  busy++;
  let page: Page | undefined;
  try {
    const launching = (warm ??= launch());
    const b = await launching.catch(() => {
      if (warm === launching) warm = undefined;
      return undefined;
    });
    if (!b) return undefined;
    page = await b.newPage({ viewport: { width: view.width, height: view.height } });
    if (view.scheme) await page.emulateMedia({ colorScheme: view.scheme });
    await page.goto(stateUrl(pageUrl, view.state), { waitUntil: "load" });
    if (view.theme) {
      const msg = JSON.stringify({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: view.theme });
      await page.evaluate(`window.postMessage(${msg}, "*")`);
    }
    // Off the critical path, so it can wait for the app's data (capped), then two frames.
    const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))";
    await page.evaluate(frames);
    await page.waitForLoadState("networkidle", { timeout: BASELINE_IDLE_MS }).catch(() => undefined);
    await page.evaluate(frames);
    const cap = (await page.evaluate(`(${LAYOUT_SCRIPT})(${JSON.stringify(selectors)})`)) as LayoutCapture;
    if (!cap.selection.length) return undefined;
    return (await dirty()) ? undefined : cap;
  } catch {
    return undefined;
  } finally {
    await page?.close().catch(() => undefined);
    busy--;
    if (!busy && warm) {
      idle = setTimeout(() => void closeWarm(), IDLE_MS);
      idle.unref?.();
    }
  }
}

/**
 * Null when no screenshot browser is ready (nothing is downloaded or started for a check). `views`: the sizes to render
 * the page at ({@link checkViews}); default the one 1280×800.
 */
export function pageRenderer(
  root: string,
  pageUrl: string,
  frame: string,
  views: readonly CheckView[] = [{ width: 1280, height: 800 }],
  options: { baseline?: LayoutBaselineOptions } = {},
): CheckRenderer | undefined {
  const browser = sharedScreenshotBrowser();
  if (browser.getStatus().state !== "ready") return undefined;
  const own = views[0];
  // The run's own frame before the step (a layout shift is compared on it only); set once it is known to be clean.
  let baseline: LayoutCapture | undefined;
  if (options.baseline && own && !own.recipe && !own.route) {
    const { selectors, dirty } = options.baseline;
    void takeBaseline(() => browser.launch(), pageUrl, own, selectors, dirty).then((b) => (baseline = b));
  }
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
        // The dev server serves the write once its watcher has seen it: wait out what is left of that (the pages open meanwhile).
        const opening = views.map((v) => b.newPage({ viewport: { width: v.width, height: v.height } }));
        for (const p of opening) p.catch(() => undefined); // awaited below; not an unhandled rejection while the wait runs
        const age = await sinceLastWrite(root, input.files);
        if (age < WATCH_MS) await new Promise((r) => setTimeout(r, WATCH_MS - age));
        await mkdir(join(root, ".inspa", "check"), { recursive: true });
        const stamp = `${Date.now().toString(36)}-${input.attempt}`;
        // Every size at once, each in its own page: a look at four sizes costs about what one did.
        const looks = await Promise.allSettled(
          opening.map(async (opened, i) => {
            const view = views[i]!;
            // A Used on screen (IN-11) is its own page, and its shot and findings are named by its route.
            const at = view.route ? { pageUrl: screenUrl(pageUrl, view.route), frame: view.route } : { pageUrl, frame };
            // The layout shift is looked for on the run's own frame, against a baseline that finished (never waited for).
            const before = i === 0 && !view.route && !view.recipe ? baseline : undefined;
            return lookAt(await opened, { root, ...at, view, started, file: `${stamp}${i ? `-${i}` : ""}.png`, ...(before ? { baseline: before } : {}) });
          }),
        );
        const shots: CheckShot[] = [];
        const findings: CheckFinding[] = [];
        const seen = new Set<string>();
        for (const l of looks) {
          if (l.status === "rejected") throw l.reason;
          shots.push(l.value.shot);
          // The same error at every size is one finding.
          for (const f of l.value.findings) {
            if (seen.has(f.message)) continue;
            seen.add(f.message);
            findings.push(f);
          }
        }
        return { shots, findings: findings.slice(0, 10) };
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

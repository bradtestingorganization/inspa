/**
 * Visual compare shots (#214): a screenshot of the viewport (whole page) and of the
 * selected element, before and after each session step, so the designer can judge a
 * step (or the whole session) visually.
 *
 *   await clearStepShots(s, n);                                    // n = the step about to be made
 *   await captureStepShots({ session: s, step: n, side: "before", url, selector });
 *   ... agent edits, checkpoint(s, ...) makes step n ...
 *   await captureStepShots({ session: s, step: n, side: "after", url, selector, sha });
 *   const list = await readStepShots(s);                           // what the compare view shows
 *
 * Storage: `<root>/.inspa/sessions/<id>/shots/` holds `<n>-<side>-page.png`,
 * `<n>-<side>-element.png` and one manifest `<n>.json` per step. The manifest records
 * the checkpoint commit the "after" shots show; {@link readStepShots} drops shots whose
 * checkpoint is no longer step n (the step was undone and replaced, or rebuilt by
 * dropping an earlier step), so the compare never shows a picture of a different state.
 *
 * Screenshots are best effort: when there is no screenshot browser (offline, nothing
 * installed), the step still happens and the manifest says why there are no shots.
 * Nothing resolves the shared screenshot browser (#184) at startup (#1451): the first step
 * shot does (Edge, Chrome, cached Chromium, then one download). The edit doesn't wait for it,
 * and shots are skipped while a download runs or after one failed.
 *
 * Capture ordering (#1369): an edit doesn't wait for its screenshots. {@link startStepShots}
 * starts the before shot as the edit starts and returns at once; the shot is kept only if the
 * files were still untouched when it finished (else the picture could show the change), the
 * after shot starts only once the before has settled, and an edit that made no step drops both.
 * Each step records the conditions it was shot in (viewport, theme, route), and the element
 * close-up keeps {@link ELEMENT_SHOT_PAD} px of the page around the element's box.
 */
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { playwrightScreenshotter, type Screenshotter } from "../handoff.js";
import { sharedScreenshotBrowser, shortError, type BrowserStatus } from "../screenshot-browser.js";
import type { Session } from "./session.js";
import { sharedStepShooter } from "./step-shooter.js";

export type ShotSide = "before" | "after";

/** Px of the page kept around the element's box in an element close-up (#1369). */
export const ELEMENT_SHOT_PAD = 16;

/** Why a before shot was not kept: the files had already changed when it was taken. */
export const BEFORE_TOO_LATE = "the change landed before the before shot was taken";

/** What a step was shot in, so before and after are comparable and the compare can say so (#1369). */
export interface ShotConditions {
  /** The designer's frame, CSS px. */
  width: number;
  height: number;
  /** The theme forced in the frame; unset = the app's own (system) theme. */
  theme?: string;
  /** The app route, with the data state in its query (`/invoices?state=empty`). */
  route?: string;
}

/** One side of a step: file names inside {@link shotsDir}, or why there are none. */
export interface SideShots {
  /** Whole-page (viewport-width) screenshot. */
  page?: string;
  /** Close-up of the selected element. */
  element?: string;
  /** Why this side has no screenshots, in plain words. */
  skipped?: string;
  at: string;
}

export interface StepShots {
  /** Step number (checkpoint index, 1..). */
  n: number;
  /** Checkpoint commit the "after" side shows; unset until the step exists. */
  sha?: string;
  selector?: string;
  /** The URL both sides were shot at. */
  url?: string;
  /** Viewport, theme and route both sides were shot in (#1369). */
  conditions?: ShotConditions;
  before?: SideShots;
  after?: SideShots;
  /**
   * Variant steps (#671): a page shot of every option of the set, taken when one was
   * picked (before the options' dev servers and worktrees are removed).
   */
  options?: OptionShot[];
}

/** One option of a picked variant set (#671). */
export interface OptionShot {
  /** `a`, `b`, `c`, … */
  letter: string;
  /** `Option B (Bold)`. */
  label: string;
  /** The agent's one-line description of the option. */
  summary?: string;
  /** True for the option the designer continued with. */
  picked?: boolean;
  /** Page screenshot, `<n>-option-<letter>.png` inside {@link shotsDir}. */
  page?: string;
  /** Why this option has no screenshot, in plain words. */
  skipped?: string;
}

export interface OptionShotsOptions {
  session: Pick<Session, "root" | "id">;
  /** The variant step (checkpoint index) the pick made. */
  step: number;
  /** That step's checkpoint commit. */
  sha: string;
  /** Every option of the set, with its live dev server URL. */
  options: (Omit<OptionShot, "page" | "skipped"> & { url: string })[];
  screenshot?: Screenshotter;
  browserStatus?: () => BrowserStatus;
  /** Give up after this long for the whole set (default 20 s). */
  timeoutMs?: number;
}

export interface CaptureOptions {
  session: Pick<Session, "root" | "id">;
  step: number;
  side: ShotSide;
  /** URL of the running app (the dev server, which hot-reloads the edit). */
  url: string;
  /** CSS selector of the selected element (adds the element close-up). */
  selector?: string;
  /** Viewport, theme and route the change was made in (#1369); recorded on the step. */
  conditions?: ShotConditions;
  /** For the "after" side: the step's checkpoint commit. */
  sha?: string;
  /** Injectable screenshotter (tests). Default: the warm step shooter, only when the shared browser is ready. */
  screenshot?: Screenshotter;
  /** Status of the default browser (tests). Default: `sharedScreenshotBrowser().getStatus()`. */
  browserStatus?: () => BrowserStatus;
  /** Give up after this long (default 20 s); the side is then skipped with a reason. */
  timeoutMs?: number;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FILE_RE = /^\d{1,5}-((before|after)-(page|element)|option-[a-z]{1,3})\.png$/;
const LETTER_RE = /^[a-z]{1,3}$/;

/** `<root>/.inspa/sessions/<id>/shots`. */
export function shotsDir(root: string, id: string): string {
  if (!ID_RE.test(id)) throw new Error(`Invalid session id: ${id}`);
  return join(resolve(root), ".inspa", "sessions", id, "shots");
}

/**
 * Absolute path of a shot file, or null when `name` isn't a shot file name. Guards
 * `GET /api/session/shots/<id>/<name>` against path tricks.
 */
export function shotPath(root: string, id: string, name: string): string | null {
  if (!ID_RE.test(id) || !FILE_RE.test(name)) return null;
  return join(shotsDir(root, id), name);
}

function checkStep(step: number): void {
  if (!Number.isInteger(step) || step < 1 || step > 99999) throw new RangeError(`Invalid step ${step}`);
}

async function readManifest(dir: string, step: number): Promise<StepShots | undefined> {
  try {
    const m = JSON.parse(await readFile(join(dir, `${step}.json`), "utf8")) as StepShots;
    return m && m.n === step ? m : undefined;
  } catch {
    return undefined;
  }
}

async function writeManifest(dir: string, m: StepShots): Promise<void> {
  const file = join(dir, `${m.n}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(m, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

/** Remove step `step`'s shots and manifest (before a new step `step` is made). */
export async function clearStepShots(session: Pick<Session, "root" | "id">, step: number): Promise<void> {
  checkStep(step);
  const dir = shotsDir(session.root, session.id);
  await rm(join(dir, `${step}.json`), { force: true });
  for (const side of ["before", "after"]) {
    for (const kind of ["page", "element"]) await rm(join(dir, `${step}-${side}-${kind}.png`), { force: true });
  }
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const opt = new RegExp(`^${step}-option-[a-z]{1,3}\\.png$`);
  for (const name of names) if (opt.test(name)) await rm(join(dir, name), { force: true });
}

/** Why the default screenshotter can't run right now, or undefined when it can. */
export function browserNotReady(status: BrowserStatus): string | undefined {
  switch (status.state) {
    case "ready":
    case "checking": // being resolved right now: the shot's own launch shares that resolution
      return undefined;
    case "unavailable":
      return `no screenshot browser (${status.reason})`;
    case "downloading":
      return "the screenshot browser was still downloading";
    default:
      return "the screenshot browser wasn't set up yet";
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error(`screenshots took longer than ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        ok(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        fail(e);
      },
    );
  });
}

/**
 * Screenshot the app (page + selected element) for one side of a step and record it in
 * the step's manifest. Never throws for screenshot failures: the side is then recorded
 * as skipped, with the reason. Returns the updated manifest.
 */
export async function captureStepShots(opts: CaptureOptions): Promise<StepShots> {
  checkStep(opts.step);
  const dir = shotsDir(opts.session.root, opts.session.id);
  await mkdir(dir, { recursive: true });
  const prev = await readManifest(dir, opts.step);
  const m: StepShots = prev ?? { n: opts.step };
  if (opts.selector) m.selector = opts.selector;
  m.url = opts.url;
  if (opts.conditions) m.conditions = { ...opts.conditions };
  if (opts.side === "after" && opts.sha) m.sha = opts.sha;

  const at = new Date().toISOString();
  const pageName = `${opts.step}-${opts.side}-page.png`;
  const elName = `${opts.step}-${opts.side}-element.png`;
  let side: SideShots;
  let shooter = opts.screenshot;
  const notReady = shooter ? undefined : browserNotReady((opts.browserStatus ?? (() => sharedScreenshotBrowser().statusOnDemand()))());
  shooter ??= sharedStepShooter().shoot;
  if (notReady) {
    side = { skipped: notReady, at };
  } else {
    try {
      const pageFile = join(dir, pageName);
      const elementFile = join(dir, elName);
      const c = opts.conditions;
      const written = await withTimeout(
        shooter([
          {
            url: opts.url,
            pageFile,
            ...(opts.selector ? { selector: opts.selector, elementFile, pad: ELEMENT_SHOT_PAD } : {}),
            ...(c ? { viewport: { width: c.width, height: c.height } } : {}),
            ...(c?.theme ? { theme: c.theme } : {}),
            // The after side loads the page again: the hot reload has settled by then.
            ...(opts.side === "after" ? { fresh: true } : {}),
          },
        ]),
        opts.timeoutMs ?? 20_000,
      );
      const got = new Set(written.map((f) => resolve(f)));
      side = {
        ...(got.has(resolve(pageFile)) ? { page: pageName } : {}),
        ...(got.has(resolve(elementFile)) ? { element: elName } : {}),
        at,
      };
      if (!side.page && !side.element) side.skipped = "the screenshot browser didn't write any screenshots";
    } catch (e) {
      side = { skipped: shortError(e), at };
    }
  }
  m[opts.side] = side;
  await writeManifest(dir, m);
  return m;
}

export interface StepShotRunOptions extends Omit<CaptureOptions, "side" | "sha"> {
  /**
   * True when the files have changed since the edit started (the step's checkpoint exists, or the
   * working tree differs from the checkpoint the edit started from). Asked once the before shot is
   * on disk: a shot that finished while the files were still untouched cannot show the change.
   */
  dirty?: () => Promise<boolean>;
  /**
   * The checkpoint commit the edit starts from. When the before shot comes too late, the previous
   * step's after shots are used instead if they show exactly this commit at the same URL and conditions.
   */
  baseSha?: string;
}

/** One edit's before / after shots, taken beside the edit (#1369). */
export interface StepShotRun {
  /** Settles when the before side is recorded (taken, skipped, or dropped as too late). Never rejects. */
  before: Promise<StepShots | undefined>;
  /** The step exists: take the after side once the before has settled. Never rejects. */
  after(sha: string): Promise<StepShots | undefined>;
  /** The edit made no step: remove what was taken, once the before has settled. */
  abandon(): Promise<void>;
}

const sameConditions = (a: ShotConditions | undefined, b: ShotConditions | undefined) =>
  (a?.width ?? 0) === (b?.width ?? 0) &&
  (a?.height ?? 0) === (b?.height ?? 0) &&
  (a?.theme ?? "") === (b?.theme ?? "") &&
  (a?.route ?? "") === (b?.route ?? "");

/**
 * The previous step's after shots as this step's before, when they show `baseSha` at the same
 * URL and conditions: the page always, the element only for the same selector.
 */
async function reuseBefore(dir: string, opts: StepShotRunOptions): Promise<SideShots | undefined> {
  if (!opts.baseSha || opts.step < 2) return undefined;
  const prev = await readManifest(dir, opts.step - 1);
  if (!prev?.after?.page || prev.sha !== opts.baseSha || prev.url !== opts.url || !sameConditions(prev.conditions, opts.conditions)) return undefined;
  try {
    const page = `${opts.step}-before-page.png`;
    await copyFile(join(dir, prev.after.page), join(dir, page));
    const side: SideShots = { page, at: prev.after.at };
    if (prev.after.element && opts.selector && prev.selector === opts.selector) {
      const element = `${opts.step}-before-element.png`;
      await copyFile(join(dir, prev.after.element), join(dir, element));
      side.element = element;
    }
    return side;
  } catch {
    return undefined;
  }
}

/**
 * Start an edit's screenshots without making the edit wait (#1369). The before shot starts now;
 * the caller goes on to run the edit, then calls `after(sha)` when the step exists or `abandon()`
 * when it doesn't. The ordering rules, all unit-tested:
 *
 * 1. this function returns before any screenshot is taken;
 * 2. a before shot is kept only if `dirty()` is still false once it is on disk; otherwise its
 *    files are removed and the side says {@link BEFORE_TOO_LATE} (or reuses the previous step's
 *    after shots when they show the same state);
 * 3. the after shot never starts before the before side has settled, so the two never share the
 *    page or write the manifest at the same time;
 * 4. `abandon()` leaves no file of the step behind.
 */
export function startStepShots(opts: StepShotRunOptions): StepShotRun {
  const dir = shotsDir(opts.session.root, opts.session.id);
  const { dirty, baseSha: _baseSha, ...capture } = opts;
  const before = (async (): Promise<StepShots | undefined> => {
    await clearStepShots(opts.session, opts.step);
    const m = await captureStepShots({ ...capture, side: "before" });
    if (!dirty || (!m.before?.page && !m.before?.element)) return m;
    if (!(await dirty().catch(() => true))) return m;
    for (const kind of ["page", "element"]) await rm(join(dir, `${opts.step}-before-${kind}.png`), { force: true });
    m.before = (await reuseBefore(dir, opts)) ?? { skipped: BEFORE_TOO_LATE, at: m.before.at };
    await writeManifest(dir, m);
    return m;
  })().catch(() => undefined);
  return {
    before,
    after: (sha) => before.then(() => captureStepShots({ ...capture, side: "after", sha })).catch(() => undefined),
    abandon: () =>
      before
        .then(() => clearStepShots(opts.session, opts.step))
        .catch(() => undefined)
        .then(() => undefined),
  };
}

/**
 * Remove every shot of the session from step `from` on (#1369): a dropped step's pictures go
 * with it, and the later steps were rebuilt, so theirs show a state that no longer exists.
 */
export async function dropShotsFrom(session: Pick<Session, "root" | "id">, from: number): Promise<void> {
  checkStep(from);
  let names: string[];
  try {
    names = await readdir(shotsDir(session.root, session.id));
  } catch {
    return;
  }
  const steps = new Set<number>();
  for (const name of names) {
    const m = /^(\d+)[.-]/.exec(name);
    if (m && Number(m[1]) >= from) steps.add(Number(m[1]));
  }
  for (const n of steps) await clearStepShots(session, n);
}

/**
 * Variant steps (#671): screenshot every option of a picked set (one page shot each, at
 * the option's own dev server) and record them, with their labels and summaries, in step
 * `step`'s manifest, which also marks the step done (`sha`). Call it after the pick made
 * the step and before the options are cleaned up. Never throws for screenshot failures:
 * the options are then recorded without pictures, with the reason.
 */
export async function captureOptionShots(opts: OptionShotsOptions): Promise<StepShots> {
  checkStep(opts.step);
  const dir = shotsDir(opts.session.root, opts.session.id);
  await mkdir(dir, { recursive: true });
  const m: StepShots = (await readManifest(dir, opts.step)) ?? { n: opts.step };
  m.sha = opts.sha;
  const valid = opts.options.filter((o) => LETTER_RE.test(o.letter));
  const fileOf = (o: { letter: string }) => join(dir, `${opts.step}-option-${o.letter}.png`);
  let shooter = opts.screenshot;
  const notReady = shooter ? undefined : browserNotReady((opts.browserStatus ?? (() => sharedScreenshotBrowser().statusOnDemand()))());
  shooter ??= playwrightScreenshotter;
  let got = new Set<string>();
  let reason = notReady;
  if (!reason && valid.length) {
    try {
      const written = await withTimeout(
        shooter(valid.map((o) => ({ url: o.url, pageFile: fileOf(o) }))),
        opts.timeoutMs ?? 20_000,
      );
      got = new Set(written.map((f) => resolve(f)));
    } catch (e) {
      reason = shortError(e);
    }
  }
  m.options = valid.map((o) => {
    const page = got.has(resolve(fileOf(o))) ? `${opts.step}-option-${o.letter}.png` : undefined;
    return {
      letter: o.letter,
      label: o.label,
      ...(o.summary ? { summary: o.summary } : {}),
      ...(o.picked ? { picked: true } : {}),
      ...(page ? { page } : { skipped: reason ?? "the screenshot browser didn't write this option's screenshot" }),
    };
  });
  await writeManifest(dir, m);
  return m;
}

/**
 * Shots of every step of the session that still matches the step it was taken for,
 * in step order. A manifest whose `sha` isn't step n's checkpoint any more is ignored;
 * one without `sha` (the step was never completed) is ignored too.
 */
export async function readStepShots(
  session: Pick<Session, "root" | "id" | "checkpoints">,
  /** Steps whose after shot is still being taken (#1369): listed with what they have so far. */
  pending?: ReadonlySet<number>,
): Promise<StepShots[]> {
  const dir = shotsDir(session.root, session.id);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: StepShots[] = [];
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    const n = Number(m[1]);
    const shots = await readManifest(dir, n);
    if (!shots) continue;
    const inFlight = !shots.sha && !!pending?.has(n) && !!session.checkpoints[n];
    if (!inFlight && (!shots.sha || session.checkpoints[n]?.sha !== shots.sha)) continue;
    out.push(shots);
  }
  return out.sort((a, b) => a.n - b.n);
}

/**
 * The whole session at a glance (base vs. final), for the session handoff sheet: the
 * page "before" of the first step that has one, and the page "after" of the newest
 * step up to `upTo` that has one, with the steps they come from (`fromStep` 1 means the
 * session's start). Either may be missing.
 */
export function sessionCompare(
  list: StepShots[],
  upTo: number,
): { before?: string; after?: string; fromStep?: number; toStep?: number } {
  const steps = list.filter((s) => s.n <= upTo);
  const first = steps.find((s) => s.before?.page);
  const last = [...steps].reverse().find((s) => s.after?.page);
  return {
    ...(first ? { before: first.before!.page!, fromStep: first.n } : {}),
    ...(last ? { after: last.after!.page!, toStep: last.n } : {}),
  };
}

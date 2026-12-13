// Real-world apps, the Make it real stage (CP-6, #1735): once an app's routes rendered, prove the third core flow on
// it: a drawn draft screen is made real and opens at its new route. The contract with drafts (#1736, DX-18):
//
// 1. Put the recorded drawn draft in the app (`inspa/drafts/<DRAFT_NAME>/A.tsx`, the file the editor's draft host
//    keeps for a drawn screen: one heading), start Inspa on the app's dev server (proxy, fake agent) and make it real
//    with the editor's own route (hostDrafts.ts `makeDraftReal`):
//    `POST /api/drafts/make-page { name, route: MAKE_REAL_ROUTE, draft: DRAFT_NAME }`.
// 2. Assert, reading the reply the way drafts wrote it on #1735 (PR #1950):
//    (a) one new app file, the page at the reply's `file`;
//    (b) `routerFile` absent: the app routes by its files (Next app/pages, TanStack with its plugin, RR7 flatRoutes),
//        so no other file changed; `routerFile` present: that file only changed, by one entry (it names the new route
//        and drops at most one line);
//    (c) the route renders the draft's heading;
//    (d) one `POST /api/undo` (what ⌘Z sends) puts every app file back byte for byte.
//
// A 422 `no-router` ("This app's routes aren't in a file inspa can edit", or core's "no router config inspa can
// read") is `n/a (no router)`, never red: nothing was written. Which apps are wireable is the product's answer, not a
// table here.
//
// Generated route trees (`routeTree.gen.ts`) are left out of (b) and (d) unless the reply names one as its
// `routerFile`: the TanStack router plugin rewrites them whenever a route file appears; with no plugin, make-page
// edits the tree itself and it is held to the one-entry rule like any router file.
//
// Failures: Inspa not starting is infrastructure (`infra: true`, matrix.mjs retries the app once and reports it as
// infra); anything after Inspa answered is the product's (drafts lane), never retried. Every file the stage changed
// is put back when it ends, pass or fail, the recorded draft too: the checkout is cached and reused by the next run.
// A workspace with several apps (excalidraw) names the one its dev server runs in `inspaApp`: Inspa starts there, the
// draft goes there, and the files are read there (from the root, Inspa asks which app to open and, with no terminal,
// exits). Inspa's own output comes back as `log` (matrix.mjs writes it to make-real-inspa.log).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPlaywright, startInspa, stopInspa } from "./measure.mjs";
import { changedSources, restoreSources, snapshotSources } from "./real-world-prompt.mjs";

/** The route the draft is made real at, and the heading it carries. */
export const MAKE_REAL_ROUTE = "/inspa-nightly-cp6";
export const MAKE_REAL_HEADING = "Inspa nightly made this real";
/** The recorded drawn draft: its name under `inspa/drafts/`, the screen's name, and its one file (one heading). */
export const DRAFT_NAME = "inspa-nightly-cp6";
export const SCREEN_NAME = "Nightly CP-6";
export const DRAFT_FILE = `inspa/drafts/${DRAFT_NAME}/A.tsx`;
export const RECORDED_DRAFT = `export default function NightlyScreen() {\n  return (\n    <main>\n      <h1>${MAKE_REAL_HEADING}</h1>\n    </main>\n  );\n}\n`;

const GENERATED = /(?:^|\/)routeTree\.gen\.[cm]?[jt]sx?$/;
const NO_ROUTER = /no router config inspa can read|routes aren't in a file inspa can edit/i;

/** True when a make-real refusal says the app has no router inspa can wire. */
export function isNoRouter(status, body) {
  if (status < 400 || !body || typeof body !== "object") return false;
  return body.reason === "no-router" || NO_ROUTER.test(String(body.error ?? ""));
}

/** Lines added and removed between two texts (a multiset diff: enough to tell "one entry" from a rewrite). */
export function lineDelta(before, after) {
  const count = (t) => {
    const m = new Map();
    for (const l of String(t ?? "").split("\n")) {
      const k = l.trim();
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const a = count(before);
  const b = count(after);
  const added = [];
  const removed = [];
  for (const [k, n] of b) for (let i = a.get(k) ?? 0; i < n; i++) added.push(k);
  for (const [k, n] of a) for (let i = b.get(k) ?? 0; i < n; i++) removed.push(k);
  return { added, removed };
}

/**
 * The verdict on one app's Make it real. `seen` is what the driver saw:
 *   { error?, infra?, noRouter?, route?, file?, component?, routerFile?, newFiles, changed: [{ file, added, removed }], rendered, undoneFiles }
 * `file` / `routerFile`: the page and the router file make-page's reply names (`routerFile` absent for a file router);
 * `newFiles`: app files that did not exist before; `changed`: files that existed and changed (generated trees aside);
 * `undoneFiles`: app files still different after one undo; `route`: the route the product made the page at.
 */
export function judgeMakeReal(seen, { route: asked = MAKE_REAL_ROUTE } = {}) {
  if (!seen) return { ok: false, na: false, infra: false, error: "did not run" };
  const route = seen.route ?? asked;
  if (seen.noRouter) return { ok: true, na: true, infra: false, error: null };
  const fail = (error) => ({ ok: false, na: false, infra: !!seen.infra, error });
  if (seen.error) return fail(seen.error);
  const pages = seen.newFiles ?? [];
  if (!pages.length) return fail(`(a) no page file was made${seen.file ? ` (the reply named ${seen.file})` : ""}`);
  if (pages.length > 1) return fail(`(a) made ${pages.length} new files (${pages.join(", ")}), expected one page`);
  if (seen.file && pages[0] !== seen.file) return fail(`(a) made ${pages[0]}, but the reply named ${seen.file}`);
  const changed = seen.changed ?? [];
  if (!seen.routerFile && changed.length) return fail(`(b) a file router, yet ${changed.map((c) => c.file).join(", ")} changed (expected the page only)`);
  if (seen.routerFile) {
    const others = changed.filter((c) => c.file !== seen.routerFile);
    if (others.length) return fail(`(b) changed ${others.map((c) => c.file).join(", ")}, expected ${seen.routerFile} only`);
    const r = changed.find((c) => c.file === seen.routerFile);
    if (!r) return fail(`(b) the reply named ${seen.routerFile}, but it did not change`);
    const names = [route.replace(/^\//, ""), seen.component].filter(Boolean).map((n) => n.toLowerCase());
    const mentions = (l) => names.some((n) => l.toLowerCase().includes(n));
    if (!r.added.some(mentions)) return fail(`(b) ${r.file} changed but names no ${route} entry`);
    // One entry: every line it took away came back extended with the new route (a generated tree's unions and
    // children lists), but for at most one (a comma or a closing bracket moved).
    const rewritten = r.removed.filter((gone) => !r.added.some((a) => mentions(a) && a.startsWith(gone.replace(/[,;]$/, "").slice(0, 40))));
    if (rewritten.length > 1) return fail(`(b) ${r.file} changed by more than one entry (${rewritten.length} lines rewritten)`);
  }
  if (!seen.rendered) return fail(`(c) ${route} does not render the heading`);
  if (seen.undoneFiles?.length) return fail(`(d) one undo left ${seen.undoneFiles.join(", ")} changed`);
  return { ok: true, na: false, infra: false, error: null };
}

/** The report cell for one app's Make it real. */
export function makeRealCell(verdict, { max = 70 } = {}) {
  if (!verdict) return "-";
  if (verdict.na) return "n/a (no router)";
  if (verdict.ok) return "pass";
  const e = String(verdict.error ?? "");
  return `${verdict.infra ? "infra" : "**fail**"}: ${e.length > max ? `${e.slice(0, max - 1)}…` : e}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(base, method, path, body, fetchFn) {
  const res = await fetchFn(new URL(path, base), {
    method,
    // The Origin the editor's own page sends (the server only obeys its UI: packages/cli/src/guard.ts).
    headers: { "content-type": "application/json", origin: new URL(base).origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

/** Open `url` in Chromium and wait for the heading; true when it shows. */
async function rendersHeading(url, { timeoutMs = 30_000 } = {}) {
  const browser = await loadPlaywright().chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
      const shown = await page
        .getByText(MAKE_REAL_HEADING)
        .first()
        .isVisible({ timeout: 5000 })
        .catch(() => false);
      if (shown) return true;
      await sleep(2000); // the dev server may still be picking the new route up
    }
    return false;
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Drive Make it real against the Inspa at `url` (the recorded draft is already in `appDir`). Never throws for what
 * the app or Inspa did: returns `seen` as `judgeMakeReal` reads it.
 */
export async function driveMakeReal({ url, devUrl, appDir, route = MAKE_REAL_ROUTE, fetchFn = fetch, render = rendersHeading, log = () => {} }) {
  const seen = { error: null, newFiles: [], changed: [], rendered: false, undoneFiles: [] };
  try {
    const before = snapshotSources(appDir);
    const made = await api(url, "POST", "/api/drafts/make-page", { name: SCREEN_NAME, route, draft: DRAFT_NAME }, fetchFn);
    if (isNoRouter(made.status, made.body)) {
      seen.noRouter = true;
      log(`make it real: n/a (${made.body?.error ?? "no router"})`);
      return seen;
    }
    if (made.status !== 200 || !made.body?.file)
      throw new Error(`make-page answered ${made.status}: ${made.body?.error ?? "no page file"}${made.body?.reason ? ` (${made.body.reason})` : ""}`);
    seen.file = made.body.file;
    if (made.body.component) seen.component = made.body.component;
    if (made.body.routerFile) seen.routerFile = made.body.routerFile;
    // A generated route tree is left out unless it is the router file the product says it changed (TanStack with no
    // plugin to regenerate it): then it is held to the one-entry rule and to the undo.
    const skip = (f) => GENERATED.test(f) && f !== seen.routerFile;
    if (made.body.route && made.body.route !== route) seen.route = made.body.route;
    const at = seen.route ?? route;
    const after = snapshotSources(appDir);
    for (const file of changedSources(before, after)) {
      if (skip(file)) continue;
      if (!before.has(file)) seen.newFiles.push(file);
      else if (after.has(file)) seen.changed.push({ file, ...lineDelta(before.get(file).toString("utf8"), after.get(file).toString("utf8")) });
      else seen.changed.push({ file, added: [], removed: ["(the file was removed)"] });
    }
    log(
      `make it real made ${seen.newFiles.join(", ") || "no page"} at ${at} (${made.body.router ?? "router?"}${seen.routerFile ? `, router file ${seen.routerFile}` : ", file router"})${seen.changed.length ? `, changed ${seen.changed.map((c) => c.file).join(", ")}` : ""}`,
    );
    seen.rendered = await render(new URL(at, devUrl).toString());
    const undo = await api(url, "POST", "/api/undo", undefined, fetchFn);
    if (undo.status !== 200) throw new Error(`undo answered ${undo.status}: ${undo.body?.error ?? "no body"}`);
    for (let i = 0; i < 20 && changedSources(before, snapshotSources(appDir)).some((f) => !skip(f)); i++) await sleep(500);
    seen.undoneFiles = changedSources(before, snapshotSources(appDir)).filter((f) => !skip(f));
  } catch (err) {
    seen.error = String(err.message ?? err).split("\n")[0];
  }
  return seen;
}

/** Put the recorded drawn draft in the app; returns a function that takes it away again (only what it added). */
export function placeRecordedDraft(appDir) {
  const dir = join(appDir, "inspa", "drafts", DRAFT_NAME);
  const firsts = [join(appDir, "inspa"), join(appDir, "inspa", "drafts"), dir].filter((d) => !existsSync(d));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(appDir, DRAFT_FILE), RECORDED_DRAFT);
  return () => rmSync(firsts[0] ?? join(appDir, DRAFT_FILE), { recursive: true, force: true });
}

/**
 * The Make it real stage for one app whose dev server answers at `devUrl`: start Inspa on it, drive, judge, put the
 * checkout back. Never throws. `deps` swap the process and the driver for tests.
 */
export async function runMakeReal(
  app,
  appDir,
  devUrl,
  { log = () => {}, timeoutMs = 240_000, start = startInspa, stop = stopInspa, drive = driveMakeReal, env = {} } = {},
) {
  // The app Inspa opens: the checkout, or the workspace app the dev server runs (`inspaApp`).
  if (app.inspaApp) appDir = join(appDir, app.inspaApp);
  const before = snapshotSources(appDir);
  let removeDraft = () => {};
  let inspa = null;
  let seen;
  let startLog = null;
  const t0 = Date.now();
  try {
    removeDraft = placeRecordedDraft(appDir);
    try {
      inspa = await start(appDir, {
        args: ["--url", devUrl, "--proxy"],
        env,
        timeoutMs,
      });
    } catch (err) {
      inspa = err.child ? { child: err.child } : null;
      startLog = String(err.message ?? err);
      seen = {
        error: `inspa did not start: ${String(err.message ?? err).split("\n")[0]}`,
        infra: true,
      };
    }
    if (!seen)
      seen = await drive({
        url: inspa.url,
        devUrl,
        appDir,
        log: (m) => log(`${app.name}: ${m}`),
      });
  } finally {
    if (inspa?.child) await stop(inspa.child);
    restoreSources(appDir, before);
    removeDraft();
  }
  const verdict = judgeMakeReal(seen);
  log(`${app.name}: make it real ${makeRealCell(verdict)} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const inspaLog = inspa?.log ? inspa.log() : startLog;
  return { ...verdict, seen, ms: Date.now() - t0, ...(inspaLog ? { log: inspaLog } : {}) };
}

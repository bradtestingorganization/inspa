// Real-world apps, the Make it real stage (CP-6, #1735): once an app's routes rendered, prove the third core flow on
// it: a drawn draft screen is made real and opens at its new route. The contract with drafts (#1736, DX-18):
//
// 1. Start Inspa on the app's dev server (proxy, fake agent), keep a recorded one-heading draft with
//    `POST /api/explore-drafts`, and make it real with the editor's own route,
//    `POST /api/explore-drafts/<id>/make-real { to: "route", route: MAKE_REAL_ROUTE }`.
// 2. Assert (a) a new page file is in the app, (b) at most one other file changed (the router file: none for a file
//    router), by one entry only (it names the new route and drops at most one line), (c) the route renders with the
//    draft's heading, (d) one `POST /api/undo` (what ⌘Z sends) puts every file back byte for byte.
//
// An app whose routes inspa can't wire answers make-real with the product's own refusal (`reason: "no-router"`, or the
// sentence route-wire.ts / prototypes.ts write): that is `n/a (no router)`, never red. Which apps are wireable is the
// product's answer, not a table here: vite-react covers both an app with no router (excalidraw) and one with TanStack
// file routes (shadcn-admin).
//
// Generated route trees (`routeTree.gen.ts`) are left out of (b): the TanStack router plugin rewrites them whenever a
// route file appears, so they are not the router file the designer would read.
//
// Failures: Inspa not starting is infrastructure (`infra: true`, matrix.mjs retries the app once and reports it as
// infra); anything after Inspa answered is the product's (drafts lane), never retried. Every file the stage changed is
// put back when it ends, pass or fail: the checkout is cached and reused by the next run.
import { loadPlaywright, startInspa, stopInspa } from "./measure.mjs";
import {
  changedSources,
  restoreSources,
  snapshotSources,
} from "./real-world-prompt.mjs";

/** The route the draft is made real at, and the heading it carries. */
export const MAKE_REAL_ROUTE = "/inspa-nightly-cp6";
export const MAKE_REAL_HEADING = "Inspa nightly made this real";
/** The recorded draft: one screen with one heading, as the editor keeps a drawn one. */
export const RECORDED_DRAFT = {
  intent: { asked: "A screen with one heading (nightly CP-6)" },
  files: {
    "A.tsx": `export default function NightlyScreen() {\n  return <h1>${MAKE_REAL_HEADING}</h1>;\n}\n`,
  },
};

const GENERATED = /(?:^|\/)routeTree\.gen\.[cm]?[jt]sx?$/;
const NO_ROUTER =
  /no router config inspa can read|routes aren't in a file inspa can edit/i;

/** True when a make-real refusal says the app has no router inspa can wire. */
export function isNoRouter(status, body) {
  if (status < 400 || !body || typeof body !== "object") return false;
  return (
    body.reason === "no-router" || NO_ROUTER.test(String(body.error ?? ""))
  );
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
  for (const [k, n] of a)
    for (let i = b.get(k) ?? 0; i < n; i++) removed.push(k);
  return { added, removed };
}

/**
 * The verdict on one app's Make it real. `seen` is what the driver saw:
 *   { error?, infra?, noRouter?, newFiles, changed: [{ file, added, removed }], rendered, undoneFiles }
 * `newFiles`: app files that did not exist before; `changed`: files that existed and changed (generated trees aside);
 * `undoneFiles`: app files still different after one undo; `route`: the page's route when the product made it at
 * another than the one asked for.
 */
export function judgeMakeReal(seen, { route: asked = MAKE_REAL_ROUTE } = {}) {
  if (!seen)
    return { ok: false, na: false, infra: false, error: "did not run" };
  // The route the product says it made (`made.page.route`), else the one asked for.
  const route = seen?.route ?? asked;
  if (seen.noRouter) return { ok: true, na: true, infra: false, error: null };
  const fail = (error) => ({
    ok: false,
    na: false,
    infra: !!seen.infra,
    error,
  });
  if (seen.error) return fail(seen.error);
  const pages = seen.newFiles ?? [];
  if (!pages.length) return fail("(a) no page file was made");
  if (pages.length > 1)
    return fail(
      `(a) made ${pages.length} new files (${pages.join(", ")}), expected one page`,
    );
  const changed = seen.changed ?? [];
  if (changed.length > 1)
    return fail(
      `(b) changed ${changed.map((c) => c.file).join(", ")}, expected the router file only`,
    );
  if (changed.length === 1) {
    const r = changed[0];
    const seg = route.replace(/^\//, "");
    if (!r.added.some((l) => l.includes(seg)))
      return fail(`(b) ${r.file} changed but names no ${route} entry`);
    if (r.removed.length > 1)
      return fail(
        `(b) ${r.file} changed by more than one entry (${r.removed.length} lines removed)`,
      );
  }
  if (!seen.rendered) return fail(`(c) ${route} does not render the heading`);
  if (seen.undoneFiles?.length)
    return fail(`(d) one undo left ${seen.undoneFiles.join(", ")} changed`);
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
async function rendersHeading(url, { timeoutMs = 60_000 } = {}) {
  const browser = await loadPlaywright().chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await page
        .goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 })
        .catch(() => {});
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
 * Drive Make it real against the Inspa at `url`. Never throws for what the app or Inspa did: returns `seen` as
 * `judgeMakeReal` reads it.
 */
export async function driveMakeReal({
  url,
  devUrl,
  appDir,
  route = MAKE_REAL_ROUTE,
  fetchFn = fetch,
  render = rendersHeading,
  log = () => {},
}) {
  const seen = {
    error: null,
    newFiles: [],
    changed: [],
    rendered: false,
    undoneFiles: [],
  };
  try {
    const before = snapshotSources(appDir);
    const kept = await api(
      url,
      "POST",
      "/api/explore-drafts",
      RECORDED_DRAFT,
      fetchFn,
    );
    if (kept.status !== 200 || !kept.body?.draft?.id)
      throw new Error(
        `keeping the draft answered ${kept.status}: ${kept.body?.error ?? "no draft"}`,
      );
    const made = await api(
      url,
      "POST",
      `/api/explore-drafts/${encodeURIComponent(kept.body.draft.id)}/make-real`,
      { to: "route", route },
      fetchFn,
    );
    if (isNoRouter(made.status, made.body)) {
      seen.noRouter = true;
      log(`make it real: n/a (${made.body?.error ?? "no router"})`);
      return seen;
    }
    if (made.status !== 200)
      throw new Error(
        `make-real answered ${made.status}: ${made.body?.error ?? "no body"}`,
      );
    // The page's route as the product made it (the router decides; it may not be the one asked for).
    const page = made.body?.made?.page;
    if (page?.route && page.route !== route) seen.route = page.route;
    const at = seen.route ?? route;
    const after = snapshotSources(appDir);
    for (const file of changedSources(before, after)) {
      if (GENERATED.test(file)) continue;
      if (!before.has(file)) seen.newFiles.push(file);
      else if (after.has(file))
        seen.changed.push({
          file,
          ...lineDelta(
            before.get(file).toString("utf8"),
            after.get(file).toString("utf8"),
          ),
        });
      else
        seen.changed.push({
          file,
          added: [],
          removed: ["(the file was removed)"],
        });
    }
    log(
      `make it real made ${seen.newFiles.join(", ") || "no page"} at ${at}${seen.changed.length ? `, changed ${seen.changed.map((c) => c.file).join(", ")}` : ""}`,
    );
    seen.rendered = await render(new URL(at, devUrl).toString());
    const undo = await api(url, "POST", "/api/undo", undefined, fetchFn);
    if (undo.status !== 200)
      throw new Error(
        `undo answered ${undo.status}: ${undo.body?.error ?? "no body"}`,
      );
    for (
      let i = 0;
      i < 20 &&
      changedSources(before, snapshotSources(appDir)).some(
        (f) => !GENERATED.test(f),
      );
      i++
    )
      await sleep(500);
    seen.undoneFiles = changedSources(before, snapshotSources(appDir)).filter(
      (f) => !GENERATED.test(f),
    );
  } catch (err) {
    seen.error = String(err.message ?? err).split("\n")[0];
  }
  return seen;
}

/**
 * The Make it real stage for one app whose dev server answers at `devUrl`: start Inspa on it, drive, judge, put the
 * checkout back. Never throws. `deps` swap the process and the driver for tests.
 */
export async function runMakeReal(
  app,
  appDir,
  devUrl,
  {
    log = () => {},
    timeoutMs = 240_000,
    start = startInspa,
    stop = stopInspa,
    drive = driveMakeReal,
    env = {},
  } = {},
) {
  const before = snapshotSources(appDir);
  let inspa = null;
  let seen;
  const t0 = Date.now();
  try {
    try {
      inspa = await start(appDir, {
        args: ["--url", devUrl, "--proxy"],
        env,
        timeoutMs,
      });
    } catch (err) {
      inspa = err.child ? { child: err.child } : null;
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
  }
  const verdict = judgeMakeReal(seen);
  log(
    `${app.name}: make it real ${makeRealCell(verdict)} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );
  return { ...verdict, seen, ms: Date.now() - t0 };
}

// The measuring half: start the built `inspa` in a working copy, drive its UI in one headless
// browser, and return the three numbers. Everything is read at the seam the UI itself uses: the
// `inspa:select` messages the app frame posts to the Inspa page. That holds for the build plugin
// and for the proxy alike, so a fixture's two modes are measured the same way.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnv, COPY_SKIP, PRODUCT, registerGroup, unregisterGroup } from "./prepare.mjs";
import { scoreSources } from "./result.mjs";

export const CLI_BIN = join(PRODUCT, "packages", "cli", "bin", "inspa.js");
// The app frame: editor 2's first live screen on the canvas (#1007). Editor 1's single `iframe[title="Your app"]` went
// with it on 30 Nov (master doc › Decisions, "Editor base"); each screen is now an `iframe.ed-app` in its frame.
export const APP_FRAME = '[data-testid="editor-frame"] iframe.ed-app';
/** One screen on the canvas, by its `data-frame` id. */
const screenOf = (id) => `[data-testid="editor-frame"][data-frame="${String(id).replace(/["\\]/g, "\\$&")}"]`;

/**
 * How much of `box` is on the viewport, 0..1: the area of it inside the viewport over the smaller of the two areas,
 * so a frame bigger than the window (zoomed in) that fills it counts as wholly on screen.
 */
export function shareOnViewport(box, viewport) {
  if (!box || !viewport || !(box.width > 0) || !(box.height > 0)) return 0;
  const w = Math.max(0, Math.min(box.x + box.width, viewport.width) - Math.max(box.x, 0));
  const h = Math.max(0, Math.min(box.y + box.height, viewport.height) - Math.max(box.y, 0));
  const whole = Math.min(box.width * box.height, viewport.width * viewport.height);
  return whole > 0 ? (w * h) / whole : 0;
}
/**
 * Whether openScreen must fly to a screen before measuring on it (#1764). Live is not visible: the editor keeps a frame
 * live while it is within one screen of the camera's edge, for 10 s after it leaves (KEEP_ALIVE_MS) and as a warm link
 * of the focused screen (master doc › E03 SH-3), so a live frame can sit wholly off the viewport, where click-to-source
 * clicks nothing and its throttled rAF never lets a dblclick count as stable. So fly when the app frame is not attached,
 * when the zoom is below live zoom (40%: the frame only lingers), when it has no box, or when less than half of it is
 * on the viewport. With no viewport to compare against (null) the box is not judged.
 */
export function needsFlight({ attached, zoom, box, viewport }) {
  if (!attached) return true;
  if (zoom !== null && zoom !== undefined && zoom < 40) return true;
  if (!box) return true;
  if (!viewport) return false;
  return shareOnViewport(box, viewport) < 0.5;
}
/**
 * Open the screen of `route` on editor 2's canvas and return the selector of its live app (#1007). With several screens
 * (a data router's routes) the editor opens at an overview zoom where every screen is a snapshot and no app runs
 * (master doc › E03 Canvas, SH-3: live from 40%). A double-click on a screen opens it and flies the camera to it
 * (E04 FR-1), where it runs live. The page is left open: Escape shows all pages again, and with a large app the page
 * is a picture there, so there would be nothing to click. The Edit tool is then taken (E), as a person takes it.
 * A screen's `aria-label` is "<name>, <route>". With no screen for the route the first one is opened, and `matched` is
 * false (the caller then navigates its app).
 */
export async function openScreen(page, route, { deadline }) {
  const frames = page.locator('[data-testid="editor-frame"]');
  await frames.first().waitFor({ state: "attached", timeout: Math.max(1000, deadline - Date.now()) });
  const pick = () =>
    frames.evaluateAll((els, route) => {
      const hit = els.find((el) => (el.getAttribute("aria-label") ?? "").endsWith(`, ${route}`)) ?? null;
      return { id: (hit ?? els[0])?.dataset.frame ?? null, matched: !!hit, count: els.length };
    }, route);
  // The screens come in as the editor finds the app's routes, and a first "/" screen can give way to them
  // (react-router7: "/" becomes /home and /studio): pick once the set has held still for 1.5 s (10 s at most).
  let found = await pick();
  for (let since = Date.now(), until = Math.min(deadline, Date.now() + 10_000); Date.now() < until && Date.now() - since < 1500; await sleep(250)) {
    const next = await pick();
    if (next.id !== found.id || next.count !== found.count || next.matched !== found.matched) since = Date.now();
    found = next;
  }
  const screen = page.locator(screenOf(found.id));
  const selector = `${screenOf(found.id)} iframe.ed-app`;
  const live = page.locator(selector);
  // The navigator's zoom, in percent (null when it cannot be read).
  const zoomNow = async () => {
    const text = await page
      .locator('[data-testid="editor-zoom-pct"]')
      .first()
      .textContent({ timeout: 1000 })
      .catch(() => null);
    const n = Number.parseFloat(text ?? "");
    return Number.isFinite(n) ? n : null;
  };
  const viewportNow = async () => page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null));
  // Live now but below live zoom (SH-3: from 40%): the frame only lingers (KEEP_ALIVE_MS, 10 s) and then goes, so it
  // is opened like a snapshot (#1007: next-pages-react19 after the link scan's refit to 39%). Live but off the
  // viewport (#1764): opened the same way (needsFlight).
  const attached = await live.waitFor({ state: "attached", timeout: 3000 }).then(
    () => true,
    () => false,
  );
  if (
    needsFlight({
      attached,
      zoom: await zoomNow(),
      box: attached ? await live.boundingBox().catch(() => null) : null,
      viewport: await viewportNow(),
    })
  ) {
    // A screen off the viewport can't be double-clicked: Playwright would scroll the canvas's clipped world under the
    // camera, or wait on a frame that never paints. ⇧1 (fit all, SH-2) brings every screen into view first. The keys
    // are the editor page's (a keydown on its document), so focus leaves any app frame first.
    const frameEl = screen.locator(".ed-frame").first();
    if (shareOnViewport(await frameEl.boundingBox().catch(() => null), await viewportNow()) < 0.5) {
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined)).catch(() => {});
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+Digit1");
      await sleep(300);
      await page
        .locator('[data-testid="editor-world"][data-state="still"]')
        .waitFor({ state: "attached", timeout: Math.max(1000, Math.min(5000, deadline - Date.now())) })
        .catch(() => {});
      // And the screen's own box holds still (the spring can still be settling when the world reads still).
      let last = "";
      for (const until = Math.min(deadline, Date.now() + 3000); Date.now() < until; await sleep(150)) {
        const box = JSON.stringify(await frameEl.boundingBox().catch(() => null));
        if (box !== "null" && box === last) break;
        last = box;
      }
    }
    await dblclickClear(page, frameEl);
    await live.waitFor({ state: "attached", timeout: Math.max(1000, deadline - Date.now()) });
    // The flight has landed when the screen's box holds still: an Escape mid-flight flies the camera back.
    const landed = async () => {
      let last = "";
      for (; Date.now() < deadline; await sleep(200)) {
        const box = JSON.stringify(await live.boundingBox().catch(() => null));
        if (box !== "null" && box === last) break;
        last = box;
      }
    };
    await landed();
  }
  // Its own page has answered, not only the placeholder over it.
  await page
    .locator(`${selector}[data-loaded]`)
    .waitFor({ state: "attached", timeout: Math.max(1000, Math.min(60_000, deadline - Date.now())) })
    .catch(() => {});
  await takeEditTool(page);
  const zoom = await zoomNow();
  return { selector, matched: found.matched, screens: found.count, zoom: zoom === null ? null : `${zoom}%` };
}
/** In the editor's page: a point of the empty canvas, with no screen, bar or panel on it (null when there is none). */
export function clearCanvasPoint() {
  const canvas = document.querySelector('[data-testid="editor-canvas"]');
  for (let y = innerHeight - 20; canvas && y > 60; y -= 40)
    for (let x = 20; x < innerWidth; x += 40) {
      // 12 px of room around it: a screen's resize edges reach outside its frame.
      const around = [-12, 0, 12].flatMap((dx) => [-12, 0, 12].map((dy) => document.elementFromPoint(x + dx, y + dy)));
      if (
        around.every(
          (el) =>
            el &&
            canvas.contains(el) &&
            !el.closest('[data-testid="editor-frame"], button, form, [role="toolbar"], [role="dialog"]') &&
            (el === canvas || el.contains(around[4]) || around[4].contains(el)),
        )
      )
        return { x, y };
    }
  return null;
}
/**
 * Press `target` with the mouse if it shows now. Not Playwright's `click()` with a short time limit: when that runs out
 * in the middle of the click, Playwright goes on swallowing every later click on the page, which looks like a dead editor.
 */
export async function pressIfShown(page, target) {
  const at = await target
    .first()
    .evaluate(
      (el) => {
        const r = el.getBoundingClientRect();
        const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
        const top = document.elementFromPoint(x, y);
        return top && el.contains(top) && !el.disabled ? { x, y } : null;
      },
      undefined,
      { timeout: 200 },
    )
    .catch(() => null);
  if (at) await page.mouse.click(at.x, at.y);
  return !!at;
}
/** Take the Edit tool (E), and give the camera the moment it needs to glide clear of the right panel. */
export async function takeEditTool(page) {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined)).catch(() => {});
  await page.keyboard.press("e");
  await sleep(800);
}
/**
 * Where the middle of an app element is on the editor's page. The canvas draws a screen scaled, and Playwright leaves
 * that scale out: at 54% its own `click()` and `dblclick()` on an element of the app land beside it.
 */
export async function placeInFrame(frame, element, { timeout = 2000 } = {}) {
  const f = await frame.evaluate(
    (e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / (e.offsetWidth || r.width || 1) };
    },
    null,
    { timeout },
  );
  const hit = await element.evaluate(
    (e) => {
      const b = e.getBoundingClientRect();
      const stamped = e.closest("[data-inspa-src]");
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, src: stamped?.getAttribute("data-inspa-src") ?? "", tag: e.tagName.toLowerCase() };
    },
    null,
    { timeout },
  );
  return { x: f.x + hit.x * f.k, y: f.y + hit.y * f.k, src: hit.src, tag: hit.tag };
}
/**
 * The folder a change made in Inspa is written to, for the files under `workDir`: the newest design's copy of the app
 * (the first change starts one, and the original app stays as it was), or `workDir` itself while there is no design.
 * `appDir` is where `inspa` runs, when that is a folder of `workDir`. A design is a copy of the whole repository, so an
 * app in a folder of one has its files in the same folder of the design.
 */
export function editedDir(workDir, appDir = workDir) {
  const designs = join(appDir, ".inspa", "worktrees", "designs");
  if (!existsSync(designs)) return workDir;
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: workDir, encoding: "utf8", env: cleanEnv() });
  const top = r.status === 0 ? r.stdout.trim() : realpathSync(workDir);
  const inCopy = (dir, copy) => join(copy, relative(top, realpathSync(dir)));
  const [last] = readdirSync(designs)
    .map((d) => join(designs, d))
    // One still being made has no session yet, and maybe not all its files.
    .filter((d) => existsSync(join(inCopy(appDir, d), ".inspa", "sessions")))
    .sort((a, b) => statSync(b).ctimeMs - statSync(a).ctimeMs);
  return last ? inCopy(workDir, last) : workDir;
}

/** Take every design out of the app in `appDir`, with Inspa's own state about it: the next start opens the app itself. */
export function dropDesigns(appDir) {
  const git = (...args) => spawnSync("git", args, { cwd: appDir, encoding: "utf8", env: cleanEnv() });
  // A dev server that is stopping may still write here. rmSync's own retries never look again at what came in meanwhile.
  for (let left = 20; ; left--) {
    try {
      rmSync(join(appDir, ".inspa"), { recursive: true, force: true });
      break;
    } catch (err) {
      if (left <= 0 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  git("worktree", "prune");
  const branches = (git("for-each-ref", "--format=%(refname:short)", "refs/heads/inspa/").stdout ?? "").split("\n").filter(Boolean);
  if (branches.length) git("branch", "-D", ...branches);
  // Its chats and the steps of its designs, a question still waiting for an answer among them.
  const refs = (git("for-each-ref", "--format=%(refname)", "refs/inspa/").stdout ?? "").split("\n").filter(Boolean);
  for (const ref of refs) git("update-ref", "-d", ref);
}

/**
 * Double-click the frame `body` where nothing of the editor covers it. At an overview zoom a screen is a few dozen
 * pixels, and the editor's popovers can sit over it: on a second start the pages bar ("/posts/$postId/deep needs an
 * example") covers the first screens of a saved layout, so Playwright's double-click on the centre waits on "intercepts
 * pointer events" until it times out (#1610, tanstack-start-basic). Pick the first point of the box, centre first, that
 * belongs to the frame; with none, pan the canvas down (a wheel over the canvas, as a person scrolls) and look again.
 */
export async function dblclickClear(page, body, { timeout = 10_000 } = {}) {
  const until = Date.now() + timeout;
  for (let pans = 0; ; pans++) {
    await body.waitFor({ state: "visible", timeout: Math.max(1000, until - Date.now()) });
    const position = await body
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        const steps = [0.5, 0.25, 0.75, 0.1, 0.9];
        for (const fy of steps)
          for (const fx of steps) {
            const x = r.left + r.width * fx;
            const y = r.top + r.height * fy;
            const hit = document.elementFromPoint(x, y);
            if (hit && (hit === el || el.contains(hit) || hit.contains(el))) return { x: x - r.left, y: y - r.top };
          }
        return null;
      })
      .catch(() => null);
    if (position) return body.dblclick({ position, timeout: Math.max(1000, until - Date.now()) });
    if (pans >= 3 || Date.now() >= until) return body.dblclick({ timeout: Math.max(1000, until - Date.now()) });
    // Covered all over: move the camera so the frame comes out from under the popover. The wheel goes on the canvas
    // beside the left islands, away from the screens, which sit in the middle at an overview zoom.
    const view = page.viewportSize() ?? { width: 1440, height: 900 };
    await page.mouse.move(Math.round(view.width * 0.15), Math.round(view.height * 0.6));
    await page.mouse.wheel(0, -Math.round(view.height * 0.25));
    await sleep(250);
  }
}

/**
 * Wait for the editor's first-open link scan to end (#1007, #1230), `until` at most, and return how long it took (ms).
 * On a fresh project the editor asks each page for its links in one hidden frame (packages/ui/src/editor2/hostPages.ts,
 * `scanLinks`: an `aria-hidden` iframe at left -9999px on the editor page, up to 6 s per page), then saves the layout
 * again: it adds the screens those links name (next-pages: `/projects/harbor` from the footer's link), arranges them by
 * flow and refits the camera. On a slow runner that lands after the screen was opened, takes it below live zoom (SH-3)
 * and replaces its app frame, so measuring before it ends measures a frame that is about to go away.
 */
export async function waitForLinkScan(page, { until }) {
  const started = Date.now();
  const scanning = () =>
    page.evaluate(() => [...document.querySelectorAll('body > iframe[aria-hidden="true"]')].some((f) => f.style.left === "-9999px")).catch(() => false);
  while (Date.now() < until && (await scanning())) await sleep(250);
  return Date.now() - started;
}
/** How many screens the canvas holds. */
const screenCount = (page) =>
  page
    .locator('[data-testid="editor-frame"]')
    .count()
    .catch(() => 0);
/** The page script of `--stacks javascriptcore` (#1688). */
export const JSC_STACKS = fileURLToPath(new URL("./jsc-stacks.js", import.meta.url));
/** What React logs when the page it hydrates differs from the server's HTML (#1630). */
export const HYDRATION_RE = /hydrat|did not match|expected server html|did not expect server html|server html was replaced|server rendered html didn't match/i;

/**
 * True when a console message of the app frame is a hydration error. URLs are left out before the test (#1774):
 * Firefox warns "Loading failed for the module with source .../__inspa/overlay/hydration.js" for every module load
 * a navigation cancels, and the overlay's module is named `hydration.js`; that is no hydration error.
 */
export function isHydrationError(text) {
  return HYDRATION_RE.test(String(text).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'\u201c\u201d]+/gi, "<url>"));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Why a browser did not start, with the one-time setup that fixes it. Only Chromium is installed by `npm ci`'s own
 * steps; Firefox and WebKit are downloaded per machine, and on Linux WebKit also needs system libraries.
 */
export function launchHelp(browserName, err) {
  const first = String(err?.message ?? err)
    .split("\n")
    // Playwright draws a box around some messages: its border lines and edges are not words.
    .map((line) => line.replace(/[\u2500-\u257f]/g, "").trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
  const deps =
    browserName === "webkit"
      ? " On Linux WebKit also needs system libraries: `npx playwright install-deps webkit` (uses the system's package manager, as root)."
      : "";
  return `could not start ${browserName} (${first}). Install it once with \`npx playwright install ${browserName}\` in product/.${deps}`;
}

/** `playwright` is a dependency of @inspa/core; load it from there (the harness adds no dependency). */
export function loadPlaywright() {
  return createRequire(join(PRODUCT, "packages", "core", "package.json"))("playwright");
}

/**
 * Start `inspa --no-open --port 0` (`bin`, default this repo's build) with the fake agent in `cwd`. Resolves with `{ child, url, t0,
 * readyMs, log }` once it prints its URL; `t0` is when the command was started, the zero of every timing.
 */
export function startInspa(cwd, { args = [], env = {}, timeoutMs = 120_000, bin = CLI_BIN } = {}) {
  let log = "";
  const t0 = Date.now();
  // `bin`: this repo's built CLI by default; an installed copy for the tarball runs (from-tarballs.mjs).
  const child = spawn(process.execPath, [bin, "canvas", "--no-open", "--port", "0", ...args], {
    cwd,
    env: cleanEnv({ INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1", ...env }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32", // own process group: the dev server it starts is stopped with it
    windowsHide: true,
  });
  registerGroup(child.pid);
  return new Promise((resolve, reject) => {
    const fail = (message) => {
      clearTimeout(timer);
      const err = new Error(`${message}\n${log.slice(-2000)}`);
      err.child = child;
      reject(err);
    };
    const timer = setTimeout(() => fail(`inspa did not print its URL in ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
    const onData = (buf) => {
      log += buf.toString();
      const m = /Inspa is running at (http:\/\/\S+)/.exec(log);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1], t0, readyMs: Date.now() - t0, log: () => log });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("error", (err) => fail(`inspa could not start: ${err.message}`));
    child.once("exit", (code) => fail(`inspa exited (code ${code}) before starting`));
  });
}

/** Stop `inspa` and everything it started: SIGTERM first (its own shutdown), then the whole group. */
export async function stopInspa(child) {
  if (!child || child.pid === undefined) return;
  const killGroup = () => {
    try {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  };
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    if (process.platform === "win32") killGroup();
    else child.kill("SIGTERM");
    await Promise.race([exited, sleep(5000)]);
  }
  killGroup(); // a dev server that outlived its parent
  unregisterGroup(child.pid);
}

/** Text files of a working copy with their content, to see which ones an edit changed. */
export function snapshotFiles(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (COPY_SKIP.has(entry.name)) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|jsx?|mjs|cjs|json|mdx?|html|css)$/.test(entry.name) && statSync(full).size < 1_000_000)
        out.set(relative(dir, full).split("\\").join("/"), readFileSync(full, "utf8"));
    }
  };
  walk(dir);
  return out;
}

/** `files` of the app in `dir` without those git ignores: what a dev server writes for itself (`.astro/`) is no change to the app. */
export function notIgnored(dir, files) {
  if (!files.length) return files;
  const r = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: dir, encoding: "utf8", env: cleanEnv(), input: files.join("\0") });
  const ignored = new Set(r.status === 0 ? r.stdout.split("\0") : []);
  return files.filter((file) => !ignored.has(file));
}

/** Paths whose content differs between two snapshots (changed or new). */
export function changedFiles(before, after) {
  return [...after.keys()].filter((file) => before.get(file) !== after.get(file)).sort();
}

/**
 * Drive the UI at `url` and measure. Never throws for something the app or Inspa did wrong: that
 * goes into the returned object (`error`, and the phases that could not run stay empty).
 * `diagDir`: where a run that did not pass leaves `failure.png` (the editor page as it was); what the canvas held then
 * is `diagnostics` in the returned object (#1007: a hosted runner's failures could not be read from text alone).
 */
const TEXT_APIS = new Set(["/api/text", "/api/text-edit"]);
const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
};
/** Whether a response is the Inspa server's answer to a text inspection or a text edit. */
export function isTextApi(url) {
  return TEXT_APIS.has(pathOf(url));
}

/**
 * One trace entry for the Inspa server's answer to `/api/text` or `/api/text-edit` (#969, #1523): its status; for a
 * refusal its reason, `why`, `at` and the start of its error; whether the request carried the selection's tokens (an
 * edit without the build plugin needs them, #1615); and, for `/api/text`, which element the editor asked about (`src`,
 * `usage`) and whether its text is editable. A gesture on one element that asks about another (an ancestor, the
 * route's `<Outlet />`) then shows in the trace. `headers`: the request's, lower-case names (Playwright's).
 */
export function textAnswer({ t, url, status, body, headers = {} }) {
  const api = pathOf(url);
  const asked = {};
  if (api === "/api/text") {
    const q = new URL(url).searchParams;
    if (q.get("src")) asked.src = q.get("src").slice(0, 160);
    if (q.get("usage")) asked.usage = q.get("usage").slice(0, 160);
    // `lookup`: whose read this is. The direct edit's (the editor's useDirectEdit, once the frame's overlay offered the
    // text) sends the words on the page (`&text=`); the Inspector's selection read does not (#1874: the two 200s in
    // next-app-router-playground's trace were the Inspector's, and the direct edit never looked its text up).
    asked.lookup = q.has("text") ? "direct-edit" : "inspector";
  }
  const answer = {
    t,
    api,
    status,
    ...asked,
    ...(body?.ok === false || status >= 400 ? { reason: body?.reason, why: body?.why, at: body?.at, error: String(body?.error ?? "").slice(0, 200) } : {}),
    tokens: Boolean(headers["x-inspa-selection-tokens"]),
  };
  if (api === "/api/text") answer.editable = body?.editable;
  return answer;
}

/**
 * Why a committed direct edit left every file as it was, from the Inspa server's answers to the page (#969): the text
 * edit it refused (409 busy, 422 stale, ...), or none sent at all. Empty when it said yes, which points at the file
 * watch instead. `answers`: `{ api, status, reason?, error? }` in the order they came.
 */
export function serverSaid(answers) {
  const edit = answers.filter((a) => a.api === "/api/text-edit").at(-1);
  if (!edit) return " (the editor sent the Inspa server no text edit)";
  if (edit.status >= 400) return ` (the Inspa server answered ${edit.status}${edit.reason ? ` ${edit.reason}` : ""}${edit.error ? `: ${edit.error}` : ""})`;
  return "";
}

/**
 * Why a double-click left no text edit field in the app frame, from what the Inspa server was asked after it
 * (`answers` as `textAnswer` records them, `since` the gesture's time). The editor only makes the element editable once
 * the direct edit's own lookup (`GET /api/text` with the page's words) said yes, so a red cell says which side stopped:
 * the editor never looked the text up (the frame never offered it, #1874), the server refused or said no, or the server
 * said yes and the frame still made nothing editable.
 */
export function whyNoField(answers, since) {
  const lookup = answers.filter((a) => a.api === "/api/text" && a.lookup === "direct-edit" && a.t >= since).at(-1);
  if (!lookup) return " (the editor never looked the text up after the double-click)";
  if (lookup.status >= 400)
    return ` (the text lookup was refused: ${lookup.status}${lookup.reason ? ` ${lookup.reason}` : ""}${lookup.why ? ` (${lookup.why})` : ""}${lookup.error ? `: ${lookup.error}` : ""})`;
  if (lookup.editable !== true) return " (the server said the text can't be edited in place)";
  return " (the server said editable, but the frame made nothing editable)";
}

export async function measure({
  url,
  t0,
  manifest,
  workDir,
  // Where `inspa` runs, when that is a folder of `workDir` (a monorepo).
  appDir = workDir,
  via = "plugin",
  browser: browserName = "chromium",
  stacks = null,
  timeoutMs = 120_000,
  // From `t0`: when click-to-source stops clicking (the elements left are misses) and when the direct edit is no longer
  // tried, so a canvas that keeps replacing the app frame ends in a result and its diagnostics before the matrix's
  // 600 s cell limit (#1007: next-pages-react19 plugin hit that limit and left nothing to read).
  locateUntilMs = 420_000,
  editUntilMs = 480_000,
  headless = true,
  log = () => {},
  diagDir = null,
}) {
  // A Server Component's element (`server: true`) can have no source without the build plugin (#1530, #1433): it may select nothing.
  const refuses = (el) => el.server === true && via === "proxy";
  const out = {
    firstSelectableMs: null,
    resolutionMs: null,
    sources: scoreSources([]),
    edit: {
      attempted: false,
      element: null,
      text: manifest.edit.text,
      file: null,
      fileChanged: false,
      pageChanged: false,
      pageChangedVia: null,
      changedFiles: [],
      success: false,
    },
    hydration: [],
    error: null,
    // Set only when the run did not pass: what the canvas held at the end, and each time the app frame was opened again.
    diagnostics: null,
  };
  const reopened = [];
  // Elements measured again because the app frame was replaced while they were measured (#1007, #1230). Bounded, so
  // a canvas that keeps replacing it still ends in a result; each one is in the log and the diagnostics.
  const remeasured = [];
  let browser;
  let page = null;
  let appSel = null;
  try {
    browser = await loadPlaywright()[browserName].launch({ headless });
  } catch (err) {
    out.error = launchHelp(browserName, err);
    return out;
  }
  try {
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // Hydration errors (#1630): a page Inspa changed so that React threw the server HTML away. Only
    // the app frame counts; the first 300 characters of each message are kept.
    const noteHydration = (text) => {
      if (isHydrationError(text) && out.hydration.length < 20) out.hydration.push(text.slice(0, 300));
    };
    page.on("console", (msg) => {
      if ((msg.type() === "error" || msg.type() === "warning") && msg.page() && msg.frame?.() !== page.mainFrame()) noteHydration(msg.text());
    });
    page.on("pageerror", (err) => noteHydration(String(err?.message ?? err)));
    // --stacks javascriptcore: every frame of the page gets the imitation before its own scripts run.
    if (stacks === "javascriptcore") await page.addInitScript({ path: JSC_STACKS });
    // Record every selection the app frame reports to the Inspa page (top frame only). What a direct edit went through
    // (#1007), for its result: the text messages each side sends (`inspa:text-*` and `inspa:tree` reaching the Inspa
    // page; `inspa:select-node`, `inspa:text-ask` and `inspa:text-begin` reaching an app frame) and, in an app frame,
    // every element made editable or not (a field that comes and goes between two polls shows up here).
    await page.addInitScript(() => {
      const trace = (what) => window.__compatEditTrace.length < 300 && window.__compatEditTrace.push({ t: Date.now(), ...what });
      window.__compatEditTrace = [];
      if (window.top !== window) {
        window.addEventListener("message", (event) => {
          const d = event.data;
          if (d && (d.type === "inspa:select-node" || d.type === "inspa:text-ask" || d.type === "inspa:text-begin")) trace({ got: d.type, src: d.src });
        });
        new MutationObserver((records) => {
          for (const r of records)
            trace({
              attr: r.attributeName,
              on: r.target.tagName?.toLowerCase(),
              value: r.target.getAttribute?.(r.attributeName),
              connected: r.target.isConnected,
            });
        }).observe(document, { attributes: true, subtree: true, attributeFilter: ["contenteditable", "data-inspa-editing"] });
        return;
      }
      window.__compatSelects = [];
      window.addEventListener("message", (event) => {
        const d = event.data;
        // A ⌘-click on an icon picks the shape drawn inside its svg. `pressOn` notes the svg, and which of the two came last
        // was chance.
        const shape = /^(path|g|circle|rect|line|polyline|polygon|ellipse|use)$/.test(d?.tag);
        if (d && d.type === "inspa:select" && !shape) window.__compatSelects.push({ src: typeof d.src === "string" ? d.src : "", tag: d.tag, t: Date.now() });
        if (d && (d.type === "inspa:tree" || (typeof d.type === "string" && d.type.startsWith("inspa:text-"))))
          // A commit says what it carries (#969): typed text that never reached the field commits the wrong words.
          trace({
            message: d.type,
            src: d.src,
            ...(d.type === "inspa:text-commit" ? { text: String(d.text ?? "").slice(0, 80), before: String(d.before ?? "").slice(0, 80) } : {}),
          });
      });
    });
    // Editor 2 (#1007) shields its frames: the pointer reaches the canvas and the editor hit-tests the frame's boxes, so
    // no `inspa:select` comes up any more. A click is a press at the element's place on the page, ⌘/Ctrl held so the
    // editor selects the deepest stamped element (not the component around it), as a click in editor 1 did. The
    // selection is the editor's ring (editor-sel); its source is the clicked element's nearest `data-inspa-src`, the
    // stamp the editor's box tree is built from.
    const selects = () => page.evaluate(() => window.__compatSelects ?? []).catch(() => []);
    const noteSelect = (src, tag) => page.evaluate(([src, tag]) => window.__compatSelects?.push({ src, tag, t: Date.now() }), [src, tag]).catch(() => {});
    const selRing = page.locator('[data-testid="editor-sel"]');
    const pressOn = async (el, { timeout = 2000 } = {}) => {
      const hit = await placeInFrame(page.locator(appSel).first(), target(el), { timeout });
      const { x, y } = hit;
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await page.mouse.move(x, y);
      await sleep(120); // the editor asks the frame's boxes when the pointer comes in (ENTER_MS)
      await page.keyboard.down(mod);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(mod);
      // The editor's ring is up: that is the selection; record it with the stamp it came from.
      if (
        await selRing
          .first()
          .isVisible({ timeout: 1000 })
          .catch(() => false)
      )
        await noteSelect(hit.src, hit.tag);
    };
    await page.goto(new URL("/?view=editor", url).toString(), { waitUntil: "domcontentloaded", timeout: timeoutMs });
    const deadline = t0 + timeoutMs;
    // The screen to measure on: the manifest's route (else the start page), live on the canvas (openScreen).
    const route = manifest.route ?? "/";
    let opened = await openScreen(page, route, { deadline });
    log(
      `screen ${opened.matched ? route : `${route} not on the canvas; the first one`} open after ${((Date.now() - t0) / 1000).toFixed(1)}s (${opened.screens} on the canvas)`,
    );
    appSel = opened.selector;
    let app = page.frameLocator(appSel).first();
    const target = (el) => app.locator(el.selector).first();
    const isRendered = (el) =>
      target(el)
        .isVisible({ timeout: 1000 })
        .catch(() => false);

    // No screen for the route on the canvas: navigate the first screen's app there.
    const navigateToRoute = async () => {
      await app.locator("body").waitFor({ state: "attached", timeout: Math.max(1000, deadline - Date.now()) });
      // The frame starts as about:blank, where "/app" means Inspa's own page: wait for the app's document (#1688),
      // and for it to finish loading (#1774): a navigation while its modules are on their way cancels them, and
      // Firefox warns "Loading failed for the module ..." for each one.
      for (; Date.now() < deadline; await sleep(100)) {
        const [href, state] = await app
          .locator("body")
          .evaluate(() => [window.location.href, document.readyState], null, { timeout: 2000 })
          .catch(() => ["", ""]);
        if (/^https?:/.test(href) && state === "complete") break;
      }
      await app.locator("body").evaluate((_, route) => window.location.assign(route), manifest.route);
    };
    if (!opened.matched) await navigateToRoute();

    // The live app frame can go away after openScreen picked it (#1007): on a slow runner the editor can still re-key
    // or settle its screens once it has found the app's routes, and a selector of the old screen then matches nothing,
    // so every element reads as "not on the page". Before each phase, open the screen again when its frame is gone.
    const reopenIfGone = async (phase) => {
      if (
        (await page
          .locator(appSel)
          .count()
          .catch(() => 0)) > 0
      )
        return;
      // Four times at most (measuring an element again can spend some, #1007), 20 s each: a canvas that keeps the screen
      // below live zoom (#1230) must end in a result, not the cell's time limit.
      if (reopened.length >= 4) return;
      const was = appSel;
      opened = await openScreen(page, route, { deadline: Math.min(deadline, Date.now() + 20_000) }).catch(() => opened);
      appSel = opened.selector;
      app = page.frameLocator(appSel).first();
      if (!opened.matched) await navigateToRoute().catch(() => {});
      reopened.push({ phase, was, now: appSel });
      log(`the app frame was gone before ${phase}; opened the screen again (${opened.screens} on the canvas, zoom ${opened.zoom})`);
    };

    // 1. First selectable: click until the app frame answers with a selection that has a source.
    let rendered = [];
    let lastReload = Date.now();
    while (Date.now() < deadline) {
      rendered = [];
      for (const el of manifest.elements) if (await isRendered(el)) rendered.push(el);
      if (rendered.length) break;
      if (Date.now() - lastReload > 45_000) {
        // A dev server's first page load can hang under load; ask again (as the e2e specs do).
        await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
        // The reloaded editor opens at its own camera again: open the screen again (a route it has; else the start page).
        opened = await openScreen(page, opened.matched ? route : "/", { deadline }).catch(() => opened);
        appSel = opened.selector;
        app = page.frameLocator(appSel).first();
        lastReload = Date.now();
      }
      await sleep(250);
    }
    if (rendered.length === 0) throw new Error(`none of the manifest's ${manifest.elements.length} elements showed up in the app frame`);
    // Two clicks on one element within ~500ms are a double-click (which starts a text edit), so one
    // element is clicked every 700ms; with two or more, alternate between two of them every 250ms.
    const selectable = rendered.filter((el) => !refuses(el));
    if (selectable.length === 0) throw new Error("every element on the page is one this mode cannot select (server: true)");
    const pair = selectable.slice(0, 2);
    out.resolutionMs = pair.length > 1 ? 250 : 700;
    let lastClicked = null;
    for (let i = 0; Date.now() < deadline && out.firstSelectableMs === null; i++) {
      lastClicked = pair[i % pair.length];
      await pressOn(lastClicked).catch(() => {});
      for (const until = Date.now() + out.resolutionMs; Date.now() < until; await sleep(40)) {
        const first = (await selects()).find((s) => s.src);
        if (first) {
          out.firstSelectableMs = first.t - t0;
          break;
        }
      }
    }
    if (out.firstSelectableMs === null) {
      const any = (await selects()).length;
      throw new Error(
        any ? `the app frame reported ${any} selection(s), none with a source location` : "clicks in the app frame selected nothing before the timeout",
      );
    }
    log(`first selectable after ${(out.firstSelectableMs / 1000).toFixed(1)}s`);
    await sleep(600); // let a last in-flight click land before counting messages

    // The selected element's quick-edit bar (the overlay's element bar) floats above or below it and
    // covers part of its neighbour: a click there lands on the bar, not on the element. Clear the
    // selection first, as a person would with a click beside the page, and wait for the bar to go. Not with Escape: it
    // leaves the open page and shows all pages again. The selection's ring is the thing to wait on.
    const deselect = async () => {
      const beside = await page.evaluate(clearCanvasPoint).catch(() => null);
      if (beside) await page.mouse.click(beside.x, beside.y).catch(() => {});
      await selRing
        .first()
        .waitFor({ state: "hidden", timeout: 2000 })
        .catch(() => {});
    };

    // Click `el` and return the source of the selection it caused (null when nothing came back).
    const locate = async (el) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        await deselect();
        // Two clicks on one element within ~500ms are a double-click; with nothing selected, a click
        // on the element clicked last reports it again.
        if (lastClicked === el) await sleep(600);
        else await sleep(100); // the deselection's own message lands before the count
        const seen = (await selects()).length;
        await target(el)
          .scrollIntoViewIfNeeded({ timeout: 5000 })
          .catch(() => {});
        await pressOn(el, { timeout: 5000 }).catch(() => {});
        lastClicked = el;
        for (const until = Date.now() + 4000; Date.now() < until; await sleep(50)) {
          const fresh = (await selects()).slice(seen);
          if (fresh.length) {
            await sleep(150); // a click can report more than once; the last message is the selection
            return (await selects()).at(-1).src || null;
          }
        }
      }
      return null;
    };

    // The app frame's document, marked once: a new mark means the frame was replaced or reloaded (null: no document).
    const appDoc = () =>
      app
        .locator("html")
        .evaluate(() => (window.__compatDoc ??= Math.random().toString(36).slice(2)), null, { timeout: 2000 })
        .catch(() => null);
    // After the frame came back: its app's page loaded and the element on it again (10 s at most).
    const settled = async (el) => {
      for (const until = Date.now() + 10_000; Date.now() < until; await sleep(250)) {
        const state = await app
          .locator("body")
          .evaluate(() => document.readyState, null, { timeout: 1000 })
          .catch(() => "");
        if (state === "complete" && (await isRendered(el))) return true;
      }
      return false;
    };

    // Before click-to-source: let the editor's first-open link scan end (waitForLinkScan), up to 60 s, then the screens
    // hold still. When it added screens, open ours again even if its frame is still there: the arrange and the refit
    // that came with them take it below live zoom. Not one of reopenIfGone's four: this one is planned.
    const screensBefore = opened.screens;
    const scanMs = await waitForLinkScan(page, { until: Math.min(t0 + locateUntilMs, Date.now() + 60_000) });
    const screensNow = await screenCount(page);
    out.linkScan = { waitedMs: scanMs, screensBefore, screensAfter: screensNow };
    if (scanMs > 0 || screensNow !== screensBefore)
      log(`the editor's link scan ended after ${(scanMs / 1000).toFixed(1)}s more (${screensBefore} → ${screensNow} on the canvas)`);
    if (
      screensNow !== screensBefore ||
      (await page
        .locator(appSel)
        .count()
        .catch(() => 0)) === 0
    ) {
      const was = appSel;
      opened = await openScreen(page, route, { deadline: Math.min(t0 + locateUntilMs, Date.now() + 30_000) }).catch(() => opened);
      appSel = opened.selector;
      app = page.frameLocator(appSel).first();
      if (!opened.matched) await navigateToRoute().catch(() => {});
      out.linkScan.reopened = { was, now: appSel, screens: opened.screens };
      log(`opened the screen again after the link scan (${opened.screens} on the canvas, zoom ${opened.zoom})`);
      // Its app's page loaded again before the first click.
      for (const until = Date.now() + 10_000; Date.now() < until; await sleep(250))
        if (
          (await app
            .locator("body")
            .evaluate(() => document.readyState, null, { timeout: 1000 })
            .catch(() => "")) === "complete"
        )
          break;
    }

    // 2. Click-to-source: every element of the manifest, located vs expected.
    await reopenIfGone("click-to-source");
    const entries = [];
    let outOfTime = false;
    // The frame is gone and reopenIfGone has used its four tries: clicking would only wait on a frame that is not there.
    const frameLost = async () =>
      reopened.length >= 4 &&
      (await page
        .locator(appSel)
        .count()
        .catch(() => 0)) === 0;
    for (const el of manifest.elements) {
      // The canvas can add a screen mid-run (a route the app prefetched, #1007) and refit the camera below the live zoom.
      let opens = reopened.length;
      if (!outOfTime && Date.now() > t0 + locateUntilMs) {
        outOfTime = true;
        out.locateStoppedAt = el.id;
        log(`click-to-source stopped at ${el.id} after ${Math.round(locateUntilMs / 1000)}s: it and the elements after it are not located`);
      }
      if (!outOfTime) await reopenIfGone(`locating ${el.id}`);
      const measureOne = async () => {
        const doc = await appDoc();
        // Seen in phase 1, on the page now, or out of time: each is scored, so a miss counts against the run
        // (scoreSources) and stopping early never turns a red cell green.
        const here = rendered.includes(el) || outOfTime || (await isRendered(el));
        const located = here && !outOfTime && !(await frameLost()) ? await locate(el) : null;
        return { here, located, replaced: doc === null || (await appDoc()) !== doc };
      };
      let m = await measureOne();
      // A miss while the frame was replaced under it, or just after it was opened again (the canvas re-keying its
      // screens, which can happen a few times in a row), says nothing about the element's source: wait for the frame
      // and its page to come back, then measure that element again (3 times at most; 8 for the run).
      for (let tries = 0; !outOfTime && m.located === null && (m.replaced || reopened.length > opens) && tries < 3 && remeasured.length < 8; tries++) {
        opens = reopened.length;
        await reopenIfGone(`locating ${el.id} again`);
        await settled(el);
        remeasured.push(el.id);
        log(`the app frame was replaced while locating ${el.id}; measured it again`);
        m = await measureOne();
      }
      if (m.here && !rendered.includes(el)) rendered.push(el);
      entries.push({
        id: el.id,
        selector: el.selector,
        expected: el.source,
        located: m.located,
        rendered: m.here,
        optional: el.optional === true,
        refuse: refuses(el),
      });
    }
    out.sources = scoreSources(entries);
    log(`click-to-source ${out.sources.exact}/${out.sources.total} exact`);

    // 3. One direct text edit: double-click, type, Enter. Did the file change, and the page?
    // `out.edit.trace` (#1007): what it went through on both sides (see the init script), read from the app frame before
    // anything reloads it, and `sameDocument`: whether the app frame kept its document from before the gesture until then.
    const editTrace = [];
    let frameTrace = [];
    let editT0 = null;
    let editDoc = null;
    let onTextAnswer = null;
    const noteFrameTrace = async () => {
      frameTrace = await app
        .locator("html")
        .evaluate(() => window.__compatEditTrace ?? [], null, { timeout: 2000 })
        .catch(() => frameTrace);
      const doc = await appDoc();
      out.edit.sameDocument = editDoc !== null && doc === editDoc;
    };
    try {
      const wanted = manifest.elements.find((el) => el.id === manifest.edit.element);
      const el = rendered.includes(wanted) ? wanted : wanted.optional ? rendered[0] : null;
      if (!el) throw new Error(`the element to edit ("${wanted.id}") is not on the page`);
      out.edit.element = el.id;
      out.edit.file = manifest.edit.file ?? el.source.split(":")[0];
      if (Date.now() > t0 + editUntilMs) throw new Error(`not tried: no time left after ${Math.round(editUntilMs / 1000)}s`);
      await reopenIfGone("the direct edit");
      const toasts = new Set();
      // The editor's notices so far, once each, into the trace (a refused commit says why in one).
      const noteToasts = async () => {
        for (const text of await page
          .locator('[data-testid="editor-toast"]')
          .allTextContents()
          .catch(() => []))
          if (text.trim() && !toasts.has(text.trim())) {
            toasts.add(text.trim());
            editTrace.push({ t: Date.now(), toast: text.trim().slice(0, 200) });
          }
      };
      // Poll the app frame until it has the field ("attached") or not ("detached").
      const editField = async (state, timeoutMs) => {
        const count = () =>
          app
            .locator("[contenteditable]")
            .count()
            .catch(() => 0);
        for (const until = Date.now() + timeoutMs; ; await sleep(100)) {
          await noteToasts();
          if ((await count()) > 0 === (state === "attached")) return;
          if (Date.now() > until) throw new Error(`no text edit field ${state === "attached" ? "appeared" : "went away"} within ${timeoutMs / 1000}s`);
        }
      };
      // What the Inspa server answered (#969): a commit the file never got is either never sent, or refused (409 busy,
      // 422 stale, ...); the answer goes in the trace and in the error.
      const answers = [];
      onTextAnswer = (response) => {
        const t = Date.now();
        const url = response.url();
        if (!isTextApi(url)) return;
        const status = response.status();
        const headers = response.request().headers();
        void response
          .json()
          .catch(() => ({}))
          .then((body) => {
            const answer = textAnswer({ t, url, status, body, headers });
            answers.push(answer);
            editTrace.push(answer);
          });
      };
      page.on("response", onTextAnswer);
      editT0 = Date.now();
      editDoc = await appDoc();
      const before = snapshotFiles(workDir);
      // The edit starts once the Inspa server said where the text is written (`GET /api/text`). On a hosted runner that
      // answer took over 10 s for app-rsc's first gesture and 2.3 s for its second (out.edit.trace of #1283's compat run;
      // locally about 10 ms), so a gesture waits 30 s; `startMs` says how long it took.
      // One that still starts nothing gets one more try with a fresh selection, as `locate` clicks
      // twice; `gestures` says how many it took.
      for (let gesture = 1; ; gesture++) {
        await locate(el); // selected
        await sleep(600);
        const pressed = Date.now();
        editTrace.push({ t: pressed, gesture });
        // A double-click that could not be made says why: kept in the trace.
        await placeInFrame(page.locator(appSel).first(), target(el), { timeout: 5000 })
          .then(async ({ x, y }) => {
            await page.mouse.move(x, y);
            await page.mouse.dblclick(x, y);
          })
          .catch((err) => {
            editTrace.push({
              t: Date.now(),
              dblclick: String(err.message ?? err)
                .split("\n")
                .slice(0, 12)
                .join(" | ")
                .slice(0, 600),
            });
            throw err;
          });
        out.edit.attempted = true;
        out.edit.gestures = gesture;
        // The text edit's field is the element itself, made editable in the app frame.
        const editing = await editField("attached", 30_000).then(
          () => null,
          (err) => err,
        );
        await noteFrameTrace();
        if (!editing) {
          out.edit.startMs = Date.now() - pressed;
          break;
        }
        if (gesture === 2) throw new Error(`${editing.message}${whyNoField(answers, pressed)}`);
        log(`the double-click did not start a text edit${whyNoField(answers, pressed)}; trying once more`);
      }
      await page.keyboard.type(manifest.edit.text); // the text is selected when editing begins, so this replaces it
      await page.keyboard.press("Enter");
      const committed = Date.now();
      // The text edit's answer: on the first direct edit the server starts its session (a checkpoint of the whole
      // tree) before it writes: Enter to the new text on the page took 1.6 s locally and about 5 s on a hosted runner; a slow run (#969: its
      // `GET /api/text` 4x slower than the good one) may have gone past the 30 s this waited, so the file gets 60 s; a refusal
      // ends the wait at once. `writeMs`: Enter to the server's answer.
      const answered = () => answers.find((a) => a.api === "/api/text-edit" && a.t >= committed);
      for (const until = committed + 60_000; Date.now() < until && !out.edit.fileChanged && !(answered()?.status >= 400); await sleep(250)) {
        await noteToasts();
        // A part that other pages show too is asked about before anything is written.
        if (!answered()) await pressIfShown(page, page.locator('[data-testid="editor-reach-all"]'));
        // The first change starts a design, a copy of the app with the change; the app's own files stay as they were.
        const written = editedDir(workDir, appDir);
        out.edit.inDesign = written !== workDir;
        const after = snapshotFiles(written);
        out.edit.changedFiles = notIgnored(written, changedFiles(before, after));
        out.edit.originalChanged = out.edit.inDesign ? notIgnored(workDir, changedFiles(before, snapshotFiles(workDir))) : [];
        const wrote = out.edit.changedFiles.filter((file) => after.get(file).includes(manifest.edit.text));
        out.edit.fileChanged = manifest.edit.file ? wrote.includes(manifest.edit.file) : wrote.length > 0;
      }
      if (answered()) out.edit.writeMs = answered().t - committed;
      const shown = () =>
        app
          .getByText(manifest.edit.text, { exact: true })
          .first()
          // A design has its own dev server, and a webpack app's can take over a minute to build.
          .waitFor({ state: "visible", timeout: Math.max(15_000, Math.min(150_000, deadline - Date.now())) })
          .then(() => true)
          .catch(() => false);
      // The optimistic text in the page isn't proof; only look once the edit left edit mode.
      await editField("detached", 15_000).catch(() => {});
      if (out.edit.fileChanged && (await shown())) {
        // Rendered from the file, not just typed into the DOM: it must survive a reload of the app frame.
        out.edit.pageChangedVia = "hot-update";
        await app.locator("body").evaluate(() => window.location.reload());
        await sleep(500);
        out.edit.pageChanged = await shown();
        if (!out.edit.pageChanged) out.edit.pageChangedVia = null;
      } else if (out.edit.fileChanged) {
        await app
          .locator("body")
          .evaluate(() => window.location.reload())
          .catch(() => {});
        await sleep(500);
        out.edit.pageChanged = await shown();
        if (out.edit.pageChanged) out.edit.pageChangedVia = "reload";
      }
      out.edit.success = out.edit.fileChanged && out.edit.pageChanged;
      if (!out.edit.success)
        out.edit.error = !out.edit.fileChanged ? `no source file got the new text${serverSaid(answers)}` : "the page does not show the new text";
    } catch (err) {
      out.edit.error = String(err.message ?? err).split("\n")[0];
    }
    if (onTextAnswer) page.off("response", onTextAnswer);
    if (editT0 !== null) {
      const top = await page.evaluate(() => window.__compatEditTrace ?? []).catch(() => []);
      out.edit.trace = [...editTrace, ...top, ...frameTrace.map((e) => ({ ...e, frame: true }))]
        .filter((e) => e.t >= editT0)
        .sort((a, b) => a.t - b.t)
        .slice(0, 150)
        .map(({ t, ...e }) => ({ ms: t - editT0, ...e }));
    }
    log(`direct edit ${out.edit.success ? "changed the file and the page" : `failed: ${out.edit.error}`}`);
  } catch (err) {
    out.error = String(err.message ?? err).split("\n")[0];
  } finally {
    const failed = out.error || !out.edit.success || out.sources.exact + out.sources.refused < out.sources.total;
    if (failed && page)
      out.diagnostics = await diagnose(page, { appSel, reopened, remeasured, diagDir }).catch((err) => ({ error: String(err?.message ?? err) }));
    await browser.close().catch(() => {});
  }
  return out;
}

/**
 * What the editor page held when a run did not pass (#1007): its screens (`data-frame` id, aria-label, whether a live
 * app runs in it), whether the app frame the run measured is still there and the address it shows, and a screenshot
 * (`failure.png` in `diagDir`, which the compat workflow uploads with the results).
 */
async function diagnose(page, { appSel, reopened, remeasured, diagDir }) {
  const screens = await page
    .locator('[data-testid="editor-frame"]')
    .evaluateAll((els) => els.map((el) => ({ id: el.dataset.frame ?? null, label: el.getAttribute("aria-label"), live: !!el.querySelector("iframe.ed-app") })))
    .catch(() => []);
  const attached = appSel
    ? (await page
        .locator(appSel)
        .count()
        .catch(() => 0)) > 0
    : false;
  const appUrl = attached
    ? await page
        .frameLocator(appSel)
        .first()
        .locator("body")
        .evaluate(() => [window.location.href, document.readyState, (document.querySelector("h1")?.textContent ?? "").slice(0, 120)], null, { timeout: 2000 })
        .then(([href, readyState, h1]) => ({ href, readyState, h1 }))
        .catch(() => null)
    : null;
  let screenshot = null;
  if (diagDir) {
    mkdirSync(diagDir, { recursive: true });
    screenshot = "failure.png";
    await page.screenshot({ path: join(diagDir, screenshot), timeout: 10_000 }).catch(() => (screenshot = null));
  }
  return { appFrame: appSel, appFrameAttached: attached, app: appUrl, screens, reopened, remeasured, screenshot };
}

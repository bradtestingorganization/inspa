// Real-world apps, the prompt stage (#1610): after the canvas stage proved a direct edit, prove the agent path on the
// same running canvas, with the deterministic fake agent (`INSPA_AGENT=fake`, which `startInspa` always sets):
//
// 1. **Selected**: select the canvas entry's edit element on the first screen, send a prompt from the composer. The
//    fake's selected-run edit (packages/core/src/agent/fake.ts) writes `data-inspa-edit="a"` and a background colour on
//    that element, so it must land in the element's own source file (and only there) and the attribute must show on
//    the element in the app frame. Then ⌘Z must put the file back byte for byte.
// 2. **Nothing selected** (OP-1..4, SR-3): focus the first screen (its header, then F), clear the selection and send
//    "make the main heading say Hello". With a screen focused and nothing selected the prompt goes to that screen, so
//    it must land in the screen's page file, and the shell (layouts, root) must be untouched. Without the focus the
//    fake's open run plans whichever visible screen comes first (packages/agents/src/fake-open.ts), which is not
//    something a nightly check can pin.
//
// A red prompt makes the app red: matrix.mjs keeps the verdict as the app's `prompts`, the report gets a Prompts column
// next to the canvas's direct edit, and real-world-run.mjs `realWorldBugs` files the app's one bug in the engine lane
// (stage `prompt`, product, never retried), under the same title as any other failure of that app.
//
// Which files count: the selected prompt expects the edit element's `source` file; the open prompt expects
// `canvas.prompt.page` when the entry names one (the screen's page when the edit element lives in a component, as
// astro's island does), else `canvas.edit.file`.
//
// Like the canvas stage, every file the prompts changed is put back byte for byte when the stage ends, pass or fail:
// the checkout is cached and reused by the next run.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { INSPA_OWN, inspaLaunch, packageManagerEnv } from "./real-world-canvas.mjs";
import { cleanEnv, COPY_SKIP } from "./prepare.mjs";
import { clearCanvasPoint, dropDesigns, editedDir, loadPlaywright, notIgnored, openScreen, placeInFrame, startInspa, stopInspa } from "./measure.mjs";

/** The two prompts, as a designer types them. The fake agent's edits do not depend on the words. */
export const SELECTED_PROMPT = "Make this stand out";
export const OPEN_PROMPT = "make the main heading say Hello";
/** The line the fake agent appends to each file of an open run's plan (FAKE_OPEN_LINE in @inspa/agents). */
export const FAKE_OPEN_LINE = "// FakeAgent open run: ";
/** The attribute the fake agent's selected-run edit writes on the target element. */
export const FAKE_EDIT_ATTR = "data-inspa-edit";

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|astro|vue|svelte|html|css|mdx?|json|pug)$/;

/** The files the two prompts must land in, from the app's `canvas` entry. */
export function promptTargets(app) {
  const c = app.canvas;
  const el = c.elements.find((e) => e.id === c.edit.element);
  return {
    route: c.route ?? "/",
    selector: el.selector,
    selectedFile: el.source.split(":")[0],
    openFile: c.prompt?.page ?? c.edit.file,
    ...(c.generated ? { generated: c.generated } : {}),
  };
}

/** Source files of a working copy with their bytes, to see what a prompt changed and to put it back. */
export function snapshotSources(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (COPY_SKIP.has(entry.name)) continue;
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SOURCE_FILE.test(entry.name) && statSync(full).size < 1_000_000) out.set(relative(dir, full).split("\\").join("/"), readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

/** App files whose bytes differ between two snapshots (changed, new or gone), Inspa's own files aside. */
export function changedSources(before, after) {
  const all = new Set([...before.keys(), ...after.keys()]);
  return [...all].filter((f) => !INSPA_OWN(f) && !sameBytes(before.get(f), after.get(f))).sort();
}

const sameBytes = (a, b) => (a === undefined || b === undefined ? a === b : Buffer.compare(a, b) === 0);

/** The files under `dir` that git does not carry (ignored or never added): a design, which is a checkout, has none of them. */
export function uncarriedFiles(dir) {
  const r = spawnSync("git", ["ls-files", "--others", "-z", "--", ":!:*node_modules/*"], { cwd: dir, encoding: "utf8", env: cleanEnv(), maxBuffer: 1 << 28 });
  return new Set(r.status === 0 ? r.stdout.split("\0").filter(Boolean) : []);
}

/** Put every file that differs from `before` back as it was (a new file is removed), but for those in `skip`. */
export function restoreSources(dir, before, skip = new Set()) {
  const now = snapshotSources(dir);
  for (const file of changedSources(before, now)) {
    if (skip.has(file)) continue;
    const full = join(dir, file);
    if (before.has(file)) writeFileSync(full, before.get(file));
    else rmSync(full, { force: true });
  }
}

/**
 * The verdict on one app's two prompts. `seen` is what the driver saw:
 *   selected: { error?, changedFiles, shownInFrame, undoneFiles }   (undoneFiles: app files still changed after ⌘Z)
 *   open:     { error?, changedFiles, focused, line }               (line: the fake's open-run line, when it wrote one)
 * Pass: each prompt changed exactly its expected file (so the nothing-selected one changed the screen's page and not
 * the shell), the selected one showed in the frame, and ⌘Z left nothing changed.
 */
export function judgePrompts(seen, targets) {
  const one = (s, file, extra) => {
    if (!s) return "did not run";
    if (s.error) return s.error;
    const changed = s.changedFiles ?? [];
    if (!changed.includes(file)) return changed.length ? `landed in ${changed.join(", ")}, not ${file}` : "changed no file";
    const stray = changed.filter((f) => f !== file);
    if (stray.length) return `also changed ${stray.join(", ")} (expected only ${file})`;
    return extra(s);
  };
  const selected = one(seen.selected, targets.selectedFile, (s) => {
    if (!s.shownInFrame) return `the frame does not show the edit (no ${FAKE_EDIT_ATTR} on the element)`;
    if (s.undoneFiles?.length) return `⌘Z left ${s.undoneFiles.join(", ")} changed`;
    return null;
  });
  const open = one(seen.open, targets.openFile, () => null);
  return {
    ok: selected === null && open === null,
    selected: { ok: selected === null, error: selected },
    open: { ok: open === null, error: open },
  };
}

/** The report cell for one app: "pass" or what failed, per prompt. */
/**
 * A failed message's reason as one line: its lines joined, without the card's own title and buttons.
 */
export function failureText(text) {
  const chrome = /^(?:Fix it|Try again|See error|That didn't work\.|Nothing changed\.)$/;
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !chrome.test(l))
    .join(" ")
    .replace(/\s+/g, " ");
}

/** The report cell for one app: "pass" or what failed, per prompt (each reason cut short; result.json has it whole). */
export function promptCell(verdict, { max = 55 } = {}) {
  if (!verdict) return "–";
  const short = (e) => (String(e).length > max ? `${String(e).slice(0, max - 1)}…` : String(e));
  const part = (name, v) => (v.ok ? `${name} pass` : `${name} **fail**: ${short(v.error)}`);
  return `${part("selected", verdict.selected)}; ${part("nothing selected", verdict.open)}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** How many messages of the open chat landed, and how many failed. */
async function runCounts(page) {
  const count = (...states) => page.locator(states.map((x) => `[data-testid="chat-entry"][data-status="${x}"]`).join(", ")).count();
  return { landed: await count("landed", "done"), failed: await count("failed", "error") };
}

/** Wait until one more run than `base` landed, or one more failed; returns the failure text or null. */
/**
 * A prompt request the server refused because of the location the editor sent (`409 { reason: "stale-source" }`,
 * #1422): which location, and why (`no-token`, `rev`, `mark`...). The run card only says it in words; this names the
 * place, so the lane bug says which request was refused (#1755). `null` for any other answer.
 */
export function editRefusal(status, body) {
  if (status !== 409 || !body || typeof body !== "object" || body.reason !== "stale-source") return null;
  return { at: typeof body.at === "string" ? body.at : "", why: typeof body.why === "string" ? body.why : "" };
}

/** `the run failed: ...` with the refused location in front, when the server refused the prompt's request. */
export function withRefusal(error, refused) {
  if (!refused) return error;
  return `the prompt was refused 409 ${refused.why || "stale-source"}${refused.at ? ` at ${refused.at}` : ""}${error ? ` (${error})` : ""}`;
}

async function waitLanded(page, base, until) {
  for (; Date.now() < until; await sleep(500)) {
    // A part that other pages show too is asked about before the message is sent, or before what it wrote is kept.
    await page
      .locator('[data-testid="editor-reach-all"], [data-testid="run-allow"]')
      .first()
      .click({ timeout: 200 })
      .catch(() => {});
    const now = await runCounts(page);
    if (now.failed > base.failed) {
      const why = await page
        .locator('[data-testid="run-failure"]')
        .last()
        .innerText({ timeout: 1000 })
        .catch(() => null);
      return `the run failed${why ? `: ${failureText(why)}` : ""}`;
    }
    if (now.landed > base.landed) return null;
  }
  return "no run landed within the timeout";
}

/**
 * Select `selector` in the live app frame the way a person does in editor 2 (lib/measure.mjs `pressOn`, #1007): the
 * frames are shielded, so a ⌘/Ctrl-press at the element's place on the page, then the editor's selection ring.
 */
async function selectInFrame(page, frameSel, selector, file) {
  const element = page.frameLocator(frameSel).first().locator(selector).first();
  await element.evaluate((e) => e.scrollIntoView({ block: "center" }), null, { timeout: 2000 });
  const { x, y } = await placeInFrame(page.locator(frameSel).first(), element);
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.mouse.move(x, y);
  await sleep(120); // the editor asks the frame's boxes when the pointer comes in
  await page.keyboard.down(mod);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up(mod);
  // While the page still loads, a click can pick what is around the element: the panel names the file it picked.
  return page
    .locator('[data-testid="editor-inspector-src"]')
    .filter({ hasText: `${basename(file)}:` })
    .first()
    .waitFor({ timeout: 3000 })
    .then(
      () => true,
      () => false,
    );
}

/** Poll `fn` until it is true or `until`; returns its last value. */
async function until(fn, deadline, every = 250) {
  let v = await fn();
  while (!v && Date.now() < deadline) {
    await sleep(every);
    v = await fn();
  }
  return v;
}

/**
 * Drive both prompts in the editor at `url` (already open on the app). Never throws for what the app or Inspa did:
 * returns `{ selected, open }` as `judgePrompts` reads them.
 */
export async function drivePrompts({ url, appDir, targets, timeoutMs = 240_000, log = () => {}, browserName = "chromium", headless = true, diagDir = null }) {
  const seen = { selected: null, open: null };
  const deadline = Date.now() + timeoutMs;
  // The first change starts a design, a copy of the app: what a prompt wrote is there, and the app's own files stay.
  // Files git does not carry (the harness's own notes, what a build wrote) are not in that copy, and no prompt took them out.
  // Nor did a prompt write what the app's own dev server does.
  const uncarried = new Set([...uncarriedFiles(appDir), ...(targets.generated ?? [])]);
  const changedIn = (before) => notIgnored(editedDir(appDir), changedSources(before, written()));
  const written = () => new Map([...snapshotSources(editedDir(appDir))].filter(([file]) => !uncarried.has(file)));
  const browser = await loadPlaywright()[browserName].launch({ headless });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    // Past the first run: its welcome toast would sit over the composer.
    await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
    // The latest prompt request the server refused over its location (reset before each prompt).
    let refused = null;
    page.on("response", async (r) => {
      if (r.request().method() !== "POST" || new URL(r.url()).pathname !== "/api/edit") return;
      const found = editRefusal(r.status(), await r.json().catch(() => null));
      if (found) refused = found;
    });
    await page.goto(new URL("/?view=editor", url).toString(), {
      waitUntil: "domcontentloaded",
    });
    const shot = async (name) => diagDir && (await page.screenshot({ path: join(diagDir, `prompt-${name}.png`) }).catch(() => {}));
    // The editor on Inspa's second start in this checkout (the canvas stage's was the first): what stood in the way
    // shows in prompt-open-screen.png when the screen does not open.
    const screen = await openScreen(page, targets.route, { deadline }).catch(async (err) => {
      await shot("open-screen");
      // Playwright's call log, after the first line, says what stood in the way (a covering element, off the viewport).
      const full = String(err?.message ?? err);
      log(`the screen did not open: ${full}`);
      if (diagDir) writeFileSync(join(diagDir, "prompt-open-screen.txt"), `${full}\n`);
      throw err;
    });
    const app = page.frameLocator(screen.selector).first();

    // A click on empty canvas clears the selection and takes the keyboard from the composer.
    const clickCanvas = async () => {
      const at = await page.evaluate(clearCanvasPoint);
      if (!at) throw new Error("no empty canvas to click");
      await page.mouse.click(at.x, at.y);
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    };

    // 1. Selected: click the element until the selection chip shows, prompt from the composer, wait for it to land.
    const s = (seen.selected = {
      error: null,
      changedFiles: [],
      shownInFrame: false,
      undoneFiles: [],
    });
    try {
      const before = written();
      const selected = await until(
        () => selectInFrame(page, screen.selector, targets.selector, targets.selectedFile).catch(() => false),
        Math.min(deadline, Date.now() + 60_000),
        700,
      );
      if (!selected) throw new Error(`the element (${targets.selector}) could not be selected`);
      const base = await runCounts(page);
      await page.locator('[data-testid="composer-input"]').first().click();
      await page.keyboard.type(SELECTED_PROMPT);
      refused = null;
      await page.keyboard.press("Enter");
      const failed = await waitLanded(page, base, deadline);
      await shot("selected-landed");
      if (refused) s.refused = refused;
      if (failed) throw new Error(withRefusal(failed, refused));
      await until(async () => changedIn(before).length > 0, Math.min(deadline, Date.now() + 15_000), 500);
      s.changedFiles = changedIn(before);
      s.shownInFrame = await until(
        async () =>
          (await app
            .locator(`[${FAKE_EDIT_ATTR}]`)
            .count()
            .catch(() => 0)) > 0,
        // The design's own dev server can take over a minute to build a webpack app.
        Math.min(deadline, Date.now() + 150_000),
        500,
      );
      log(`selected prompt changed ${s.changedFiles.join(", ") || "nothing"}${s.shownInFrame ? ", shown in the frame" : ""}`);
      // ⌘Z, from the editor, not the composer. A click on the canvas, not Escape: that leaves the open page.
      await clickCanvas();
      await page.keyboard.press("ControlOrMeta+z");
      await until(async () => changedIn(before).length === 0, Math.min(deadline, Date.now() + 15_000), 500);
      s.undoneFiles = changedIn(before);
      // Whatever ⌘Z did, the open prompt starts from the checkout as it was.
      restoreSources(editedDir(appDir), before, uncarried);
    } catch (err) {
      s.error = String(err.message ?? err).split("\n")[0];
      await shot("selected-failed");
    }

    // 2. Nothing selected: clear the selection, prompt from the composer (⌘K), wait for the open run to land.
    const o = (seen.open = {
      error: null,
      changedFiles: [],
      focused: false,
      line: null,
    });
    try {
      // The panel names the selected element's file and line. One that comes back after it was let go is Inspa's: the log says so.
      const picked = page.locator('[data-testid="editor-inspector-src"]').filter({ hasText: /:\d+/ });
      let clicks = 0;
      for (let clear = 0; clear < 3; clear = (await picked.count()) ? 0 : clear + 1) {
        if (clear === 0 && ++clicks > 5) throw new Error("the element stays selected after 5 clicks on the empty canvas");
        if (clear === 0) await clickCanvas();
        await sleep(400);
      }
      if (clicks > 1) log(`the selection took ${clicks} clicks on the empty canvas to clear`);
      // Focus the first screen (its header selects it, F focuses it: SR-3), so the open run is about that screen.
      const frame = page.locator(screen.selector.replace(/ iframe\.ed-app$/, "")).first();
      const focused = () => frame.evaluate((el) => el.hasAttribute("data-focused")).catch(() => false);
      for (let i = 0; i < 3 && !(await focused()); i++) {
        await frame
          .locator('[data-testid="editor-frame-header"]')
          .first()
          .click({ position: { x: 30, y: 8 }, timeout: 5000 })
          .catch(() => {});
        await page.keyboard.press("f");
        await until(focused, Math.min(deadline, Date.now() + 3000), 200);
      }
      o.focused = await focused();
      if (!o.focused) throw new Error("the first screen could not be focused (its header, then F)");
      const before = written();
      const base = await runCounts(page);
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type(OPEN_PROMPT);
      refused = null;
      await page.keyboard.press("Enter");
      const failed = await waitLanded(page, base, deadline);
      await shot("open-landed");
      if (refused) o.refused = refused;
      if (failed) throw new Error(withRefusal(failed, refused));
      await until(async () => changedIn(before).length > 0, Math.min(deadline, Date.now() + 15_000), 500);
      o.changedFiles = changedIn(before);
      const file = join(editedDir(appDir), targets.openFile);
      // When the run was an open one, the fake's line (for the log; the verdict is on the files).
      o.line = existsSync(file)
        ? (readFileSync(file, "utf8")
            .split("\n")
            .find((l) => l.startsWith(FAKE_OPEN_LINE)) ?? null)
        : null;
      log(`open prompt changed ${o.changedFiles.join(", ") || "nothing"}`);
    } catch (err) {
      o.error = String(err.message ?? err).split("\n")[0];
      await shot("open-failed");
    }
  } catch (err) {
    const why = `inspa: ${String(err.message ?? err).split("\n")[0]}`;
    seen.selected ??= { error: why };
    seen.open ??= { error: why };
  } finally {
    await browser.close().catch(() => {});
  }
  return seen;
}

/**
 * The prompt stage for one app whose dev server answers at `devUrl`: start Inspa on it (proxy, fake agent), drive
 * both prompts, judge, and put the checkout back. Never throws for what the app or Inspa did. `deps` swap the
 * process and the browser for tests.
 */
export async function runPrompts(
  app,
  appDir,
  devUrl,
  { log = () => {}, timeoutMs = 240_000, start = startInspa, stop = stopInspa, drive = drivePrompts, env = {}, diagDir = null } = {},
) {
  const targets = promptTargets(app);
  const before = snapshotSources(appDir);
  let inspa = null;
  let seen;
  try {
    inspa = await start(appDir, {
      // The same launch as the canvas stage: an html-css app is served by Inspa itself (#1523).
      args: inspaLaunch(app, devUrl).args,
      env: { ...packageManagerEnv(app), ...env },
      timeoutMs,
    });
    seen = await drive({
      url: inspa.url,
      appDir,
      targets,
      timeoutMs,
      diagDir,
      log: (m) => log(`${app.name}: ${m}`),
    });
  } catch (err) {
    const why = `inspa: ${String(err.message ?? err).split("\n")[0]}`;
    seen = { selected: { error: why }, open: { error: why } };
    inspa = inspa ?? (err.child ? { child: err.child } : null);
  } finally {
    if (inspa?.child) await stop(inspa.child);
    restoreSources(appDir, before);
    dropDesigns(appDir);
  }
  const verdict = judgePrompts(seen, targets);
  log(`${app.name}: prompts ${verdict.ok ? "passed" : `FAILED (${promptCell(verdict)})`}`);
  return { ...verdict, seen };
}

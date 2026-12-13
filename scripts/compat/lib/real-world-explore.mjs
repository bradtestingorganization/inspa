// Real-world apps, the ×3 and Pick stage (CP-7, #1796): after the prompts (CP-5) proved one agent edit, prove the
// explore → decide flow (master doc › PF-Workflow 02 Explore, 03 Decide) on the same running app, with the fake agent
// (`INSPA_AGENT=fake`, which `startInspa` always sets):
//
//   1. Select the canvas entry's edit element on the first screen, turn ×3 on in the composer and send a prompt.
//   2. Three option frames must show on the canvas (`[data-frame^="option-"]`) and the decide strip three cards.
//   3. Preview B (its card), then Pick: the server's `POST /api/variants/continue` must answer ok and the run must not
//      fail (audit #1782 saw a red ! here).
//   4. B must land in the element's own source file and only there: the app's bytes (lib/real-world-prompt.mjs
//      `changedSources`) and git (`git status` plus `git diff` against the HEAD the stage started on) both name that
//      one file and nothing else, Inspa's own files aside.
//   5. Clean-up: every `refs/inspa/explore/*` the stage left (the losers kept as explore drafts) is deleted and every
//      app file put back byte for byte, pass or fail: the checkout is cached and reused by the next run. A ref that
//      cannot be deleted makes the stage red (the next run would start from it).
//
// A red ×3 makes the app red: matrix.mjs keeps the verdict as the app's `explore`, the report gets a ×3 Pick column,
// and real-world-run.mjs `realWorldBugs` files the app's one bug in the engine lane (stage `explore`, product, never
// retried), under the same title as any other failure of that app.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { INSPA_OWN } from "./real-world-canvas.mjs";
import {
  loadPlaywright,
  openScreen,
  startInspa,
  stopInspa,
} from "./measure.mjs";
import {
  changedSources,
  failureText,
  restoreSources,
  runCounts,
  selectInFrame,
  snapshotSources,
  until,
} from "./real-world-prompt.mjs";

/** The ×3 prompt, as a designer types it. The fake agent's options do not depend on the words. */
export const EXPLORE_PROMPT = "Try three takes on this";
/** How many options ×3 asks for, and which one the stage picks (B: not the first, so a pick that lands A is caught). */
export const OPTIONS = 3;
export const PICK_INDEX = 1;
/** Where Inspa keeps explore drafts (master doc › Terms, "Explore draft"). */
export const EXPLORE_REFS = "refs/inspa/explore/";

/** What the stage needs from the app's `canvas` entry: the element to select and the file the pick must land in. */
export function exploreTargets(app) {
  const c = app.canvas;
  const el = c.elements.find((e) => e.id === c.edit.element);
  return {
    route: c.route ?? "/",
    selector: el.selector,
    file: el.source.split(":")[0],
  };
}

const git = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0)
    throw new Error(
      `git ${args.join(" ")} failed (exit ${r.status}): ${`${r.stderr ?? ""}`.trim().slice(-300)}`,
    );
  return r.stdout;
};

/**
 * Parse `git status --porcelain=v1 -z` into paths. Renames carry the old path as an extra NUL-separated field, which is
 * skipped (the new path is the one that counts).
 */
export function statusPaths(out) {
  const parts = out.split("\0");
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    paths.push(p.slice(3));
    if (p[0] === "R" || p[0] === "C") i++;
  }
  return paths;
}

/**
 * What git sees of a working copy at `appDir` (an app may sit in a folder of its repo, like astro's example): the
 * HEAD, the paths `git status` names and the explore refs. Paths are relative to `appDir`; paths outside it are dropped.
 */
export function gitState(appDir, { run = git } = {}) {
  const prefix = run(appDir, ["rev-parse", "--show-prefix"]).trim();
  const head = run(appDir, ["rev-parse", "HEAD"]).trim();
  const inside = (p) =>
    prefix && !p.startsWith(prefix) ? null : p.slice(prefix.length);
  const status = statusPaths(
    run(appDir, [
      "-c",
      "core.quotePath=false",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
    ]),
  )
    .map(inside)
    .filter((p) => p !== null);
  const refs = run(appDir, [
    "for-each-ref",
    "--format=%(refname)",
    EXPLORE_REFS,
  ])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return { head, status, refs };
}

/** App paths git shows as changed since `before` (status lines that are new, plus commits made on top of its HEAD). */
export function gitChanged(appDir, before, { run = git } = {}) {
  const now = gitState(appDir, { run });
  const prefix = run(appDir, ["rev-parse", "--show-prefix"]).trim();
  const committed =
    now.head === before.head
      ? []
      : run(appDir, [
          "-c",
          "core.quotePath=false",
          "diff",
          "--name-only",
          before.head,
          now.head,
          "--",
          ".",
        ])
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && (!prefix || l.startsWith(prefix)))
          .map((l) => l.slice(prefix.length));
  const was = new Set(before.status);
  const paths = [
    ...new Set([...now.status.filter((p) => !was.has(p)), ...committed]),
  ]
    .filter((p) => !INSPA_OWN(p))
    .sort();
  return { paths, refs: now.refs, head: now.head };
}

/** Delete every explore ref that was not there before the stage; returns the ones still left. */
export function dropExploreRefs(appDir, keep = [], { run = git } = {}) {
  const kept = new Set(keep);
  const left = [];
  let refs;
  try {
    refs = gitState(appDir, { run }).refs;
  } catch {
    return left;
  }
  for (const ref of refs) {
    if (kept.has(ref)) continue;
    try {
      run(appDir, ["update-ref", "-d", ref]);
    } catch {
      left.push(ref);
    }
  }
  return left;
}

/**
 * The verdict on one app's ×3 and Pick. `seen` is what the driver saw:
 *   { error?, options, picked, changedFiles, gitFiles, refsMade, refsLeft }
 *   options: option frames on the canvas; picked: the letter the pick went to; changedFiles: app files whose bytes
 *   changed; gitFiles: app paths git shows as changed; refsMade: explore refs the stage left (deleted after);
 *   refsLeft: the ones the clean-up could not delete.
 */
export function judgeExplore(seen, targets) {
  const why = (() => {
    if (!seen) return "did not run";
    if (seen.error) return seen.error;
    if ((seen.options ?? 0) !== OPTIONS)
      return `${seen.options ?? 0} option frames, not ${OPTIONS}`;
    const changed = seen.changedFiles ?? [];
    if (!changed.includes(targets.file))
      return changed.length
        ? `the pick landed in ${changed.join(", ")}, not ${targets.file}`
        : "the pick changed no file";
    const stray = changed.filter((f) => f !== targets.file);
    if (stray.length)
      return `the pick also changed ${stray.join(", ")} (expected only ${targets.file})`;
    const gitStray = (seen.gitFiles ?? []).filter((f) => f !== targets.file);
    if (gitStray.length)
      return `git status shows ${gitStray.join(", ")} besides ${targets.file}`;
    if (seen.refsLeft?.length)
      return `explore refs left behind: ${seen.refsLeft.join(", ")}`;
    return null;
  })();
  return { ok: why === null, error: why };
}

/** The report cell for one app: "pass" or what failed (cut short; result.json has it whole). */
export function exploreCell(verdict, { max = 70 } = {}) {
  if (!verdict) return "–";
  if (verdict.ok) return "pass";
  const e = String(verdict.error);
  return `**fail**: ${e.length > max ? `${e.slice(0, max - 1)}…` : e}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Drive ×3 and Pick in the editor at `url` (already open on the app). Never throws for what the app or Inspa did:
 * returns `seen` as `judgeExplore` reads it. Puts the app's files back and drops the explore refs it made before it
 * returns.
 */
export async function driveExplore({
  url,
  appDir,
  targets,
  timeoutMs = 240_000,
  log = () => {},
  browserName = "chromium",
  headless = true,
  diagDir = null,
}) {
  const seen = {
    error: null,
    options: 0,
    picked: null,
    changedFiles: [],
    gitFiles: [],
    refsLeft: [],
  };
  const deadline = Date.now() + timeoutMs;
  const before = snapshotSources(appDir);
  let gitBefore = null;
  try {
    gitBefore = gitState(appDir);
  } catch (err) {
    seen.error = `git: ${String(err.message ?? err).split("\n")[0]}`;
    return seen;
  }
  let browser = null;
  try {
    browser = await loadPlaywright()[browserName].launch({ headless });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    await page.addInitScript(() =>
      localStorage.setItem("inspa.editor.welcomed", "1"),
    );
    const shot = async (name) =>
      diagDir &&
      (await page
        .screenshot({ path: join(diagDir, `explore-${name}.png`) })
        .catch(() => {}));
    let continued = null;
    // Every answer to the ×3 request, in order: in a project without the build plugin the first one is a
    // `409 stale-source no-token` the editor answers by proving the selection and sending it again, bound
    // (packages/ui/src/api/source-rev.ts `withSelection`), so only the last answer is the verdict.
    const asked = [];
    page.on("response", async (r) => {
      if (r.request().method() !== "POST") return;
      const path = new URL(r.url()).pathname;
      if (path === "/api/variants")
        asked.push({
          status: r.status(),
          body: await r.json().catch(() => null),
        });
      if (path === "/api/variants/continue")
        continued = {
          status: r.status(),
          body: await r.json().catch(() => null),
        };
    });
    await page.goto(new URL("/?view=editor", url).toString(), {
      waitUntil: "domcontentloaded",
    });
    const screen = await openScreen(page, targets.route, { deadline });

    // 1. Select the element, ×3 on, send.
    const selected = await until(
      () =>
        selectInFrame(page, screen.selector, targets.selector).catch(
          () => false,
        ),
      Math.min(deadline, Date.now() + 60_000),
      700,
    );
    if (!selected)
      throw new Error(
        `the element (${targets.selector}) could not be selected`,
      );
    const base = await runCounts(page);
    await page.locator('[data-testid="composer-input"]').first().click();
    const x3 = page.locator('[data-testid="composer-x3"]').first();
    if ((await x3.getAttribute("aria-pressed", { timeout: 5000 })) !== "true")
      await x3.click({ timeout: 5000 });
    if ((await x3.getAttribute("aria-pressed", { timeout: 2000 })) !== "true")
      throw new Error("×3 could not be turned on in the composer");
    await page.locator('[data-testid="composer-input"]').first().click();
    await page.keyboard.type(EXPLORE_PROMPT);
    await page.keyboard.press("Enter");
    const sent = await until(
      async () => {
        const last = asked.at(-1);
        if (!last)
          return (await runCounts(page)).failed > base.failed
            ? "failed"
            : false;
        if (last.status < 300) return "ok";
        // The editor's own retry with the selection's token is on its way: wait for it (or for the run to fail).
        if (isTokenAsk(last) && (await runCounts(page)).failed <= base.failed)
          return false;
        return "refused";
      },
      Math.min(deadline, Date.now() + 60_000),
      250,
    );
    if (sent !== "ok") {
      const last = asked.at(-1);
      const refusal =
        last && last.status >= 300
          ? `×3 was refused ${last.status}: ${JSON.stringify(last.body).slice(0, 200)}`
          : "";
      if (sent === "failed")
        throw new Error(await runFailure(page, refusal || "the ×3 run failed"));
      throw new Error(
        refusal
          ? `${refusal}${isTokenAsk(last) ? " (the editor never sent it again with the selection's token)" : ""}`
          : "the ×3 request was never sent (no POST /api/variants)",
      );
    }
    seen.asked = asked.map((a) => a.status);

    // 2. Three option frames and the decide strip's three cards; nothing in the app's files yet.
    const frames = page.locator('[data-frame^="option-"]');
    const cards = page.locator(
      '[data-testid="composer-decide-strip"] [data-testid="composer-decide-option"]',
    );
    const ready = await until(
      async () => {
        const failed = (await runCounts(page)).failed > base.failed;
        if (failed) return "failed";
        return (
          (await frames.count().catch(() => 0)) >= OPTIONS &&
          (await cards.count().catch(() => 0)) >= OPTIONS
        );
      },
      deadline,
      500,
    );
    seen.options = await frames.count().catch(() => 0);
    await shot("options");
    if (ready === "failed")
      throw new Error(await runFailure(page, "the ×3 run failed"));
    if (!ready)
      throw new Error(
        `${seen.options} option frames and ${await cards.count().catch(() => 0)} decide cards within the timeout, not ${OPTIONS}`,
      );
    const early = changedSources(before, snapshotSources(appDir));
    if (early.length)
      throw new Error(`the options changed ${early.join(", ")} before a pick`);
    log(`×3 drew ${seen.options} option frames`);

    // 3. Preview B, then Pick.
    const b = cards.nth(PICK_INDEX);
    await b.click({ timeout: 5000 });
    await until(
      async () =>
        (await b.getAttribute("aria-checked").catch(() => null)) === "true",
      Math.min(deadline, Date.now() + 5000),
      200,
    );
    seen.picked = String.fromCharCode(65 + PICK_INDEX);
    const landedBase = await runCounts(page);
    await page
      .locator('[data-testid="composer-decide-strip"] [data-testid="run-pick"]')
      .first()
      .click({ timeout: 5000 });
    const answered = await until(
      async () => continued !== null,
      Math.min(deadline, Date.now() + 120_000),
      250,
    );
    if (!answered)
      throw new Error(
        "the pick was never sent (no POST /api/variants/continue)",
      );
    if (continued.status >= 300)
      throw new Error(
        `the pick was refused ${continued.status}: ${JSON.stringify(continued.body).slice(0, 200)}`,
      );

    // 4. B lands in the element's file and only there.
    const landed = await until(
      async () => {
        const now = await runCounts(page);
        if (now.failed > landedBase.failed) return "failed";
        return changedSources(before, snapshotSources(appDir)).length > 0;
      },
      Math.min(deadline, Date.now() + 60_000),
      500,
    );
    if (landed === "failed")
      throw new Error(await runFailure(page, "the pick failed"));
    await sleep(1000); // a second write of the same pick would land here
    await shot("picked");
    seen.changedFiles = changedSources(before, snapshotSources(appDir));
    seen.gitFiles = gitChanged(appDir, gitBefore).paths;
    log(
      `pick ${seen.picked} changed ${seen.changedFiles.join(", ") || "nothing"} (git: ${seen.gitFiles.join(", ") || "nothing"})`,
    );
  } catch (err) {
    seen.error = String(err.message ?? err).split("\n")[0];
  } finally {
    await browser?.close().catch(() => {});
    // 5. Clean-up, pass or fail.
    restoreSources(appDir, before);
    try {
      seen.refsMade = gitState(appDir).refs.filter(
        (r) => !(gitBefore?.refs ?? []).includes(r),
      );
    } catch {
      seen.refsMade = [];
    }
    seen.refsLeft = dropExploreRefs(appDir, gitBefore?.refs ?? []);
  }
  return seen;
}

/** Whether an answer is the server asking for the selection's token (`409 stale-source no-token`), which the editor answers itself. */
export const isTokenAsk = (a) =>
  a?.status === 409 &&
  a.body?.reason === "stale-source" &&
  a.body?.why === "no-token";

/** The last run card's failure as one line, after `lead`. */
async function runFailure(page, lead) {
  const why = await page
    .locator('[data-testid="run-failure"]')
    .last()
    .innerText({ timeout: 1000 })
    .catch(() => null);
  return `${lead}${why ? `: ${failureText(why)}` : ""}`;
}

/**
 * The stage for one app whose dev server answers at `devUrl`: start Inspa on it (proxy, fake agent), drive ×3 and
 * Pick, judge, and put the checkout back. Never throws for what the app or Inspa did. `deps` swap the process and the
 * browser for tests.
 */
export async function runExplore(
  app,
  appDir,
  devUrl,
  {
    log = () => {},
    timeoutMs = 240_000,
    start = startInspa,
    stop = stopInspa,
    drive = driveExplore,
    env = {},
    diagDir = null,
  } = {},
) {
  const targets = exploreTargets(app);
  const before = snapshotSources(appDir);
  let inspa = null;
  let seen;
  try {
    inspa = await start(appDir, {
      args: ["--url", devUrl, "--proxy"],
      env,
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
    seen = { error: `inspa: ${String(err.message ?? err).split("\n")[0]}` };
    inspa = inspa ?? (err.child ? { child: err.child } : null);
  } finally {
    if (inspa?.child) await stop(inspa.child);
    restoreSources(appDir, before);
  }
  const verdict = judgeExplore(seen, targets);
  log(
    `${app.name}: ×3 and Pick ${verdict.ok ? "passed" : `FAILED (${verdict.error})`}`,
  );
  return { ...verdict, seen };
}

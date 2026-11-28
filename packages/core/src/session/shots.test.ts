import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Screenshotter } from "../handoff.js";
import { checkpoint, createSession, dropStep, handEditedFiles, undo, type Session } from "./session.js";
import {
  BEFORE_TOO_LATE,
  browserNotReady,
  captureOptionShots,
  captureStepShots,
  clearStepShots,
  dropShotsFrom,
  ELEMENT_SHOT_PAD,
  readStepShots,
  sessionCompare,
  shotPath,
  shotsDir,
  startStepShots,
} from "./shots.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let root: string;
let s: Session;

/** Fake screenshotter: writes a tiny "PNG" naming the URL + file, records every request. */
function fakeShooter(opts: { element?: boolean } = {}) {
  const calls: Parameters<Screenshotter>[0][] = [];
  const shoot: Screenshotter = async (reqs) => {
    calls.push(reqs);
    const out: string[] = [];
    for (const r of reqs) {
      if (!r.elementOnly) {
        writeFileSync(r.pageFile, `page ${r.url}`);
        out.push(r.pageFile);
      }
      if (r.elementFile && opts.element !== false) {
        writeFileSync(r.elementFile, `element ${r.selector}`);
        out.push(r.elementFile);
      }
    }
    return out;
  };
  return { shoot, calls };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-shots-test-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  writeFileSync(join(root, "App.tsx"), "v0\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  s = await createSession(root, { name: "Shots" });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Make step n the way the edit API does: before shot, edit, checkpoint, after shot. */
async function step(content: string, shoot: Screenshotter, selector = '[data-inspa-src^="App.tsx:3:"]', file = "App.tsx") {
  const n = s.cur + 1;
  await clearStepShots(s, n);
  await captureStepShots({ session: s, step: n, side: "before", url: "http://app/", selector, screenshot: shoot });
  writeFileSync(join(root, file), content);
  const cp = await checkpoint(s, { kind: "prompt", prompt: content });
  await captureStepShots({ session: s, step: n, side: "after", url: "http://app/", selector, sha: cp.sha, screenshot: shoot });
  return n;
}

describe("session shots (#214)", () => {
  it("stores page + element shots before and after a step under .inspa/sessions/<id>/shots", async () => {
    const { shoot, calls } = fakeShooter();
    await step("v1\n", shoot);
    const dir = shotsDir(root, s.id);
    expect(dir).toBe(join(root, ".inspa", "sessions", s.id, "shots"));
    for (const f of ["1-before-page.png", "1-before-element.png", "1-after-page.png", "1-after-element.png"]) {
      expect(existsSync(join(dir, f))).toBe(true);
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]![0]).toMatchObject({ url: "http://app/", selector: '[data-inspa-src^="App.tsx:3:"]' });
    const [shots] = await readStepShots(s);
    expect(shots).toMatchObject({
      n: 1,
      sha: s.checkpoints[1]!.sha,
      before: { page: "1-before-page.png", element: "1-before-element.png" },
      after: { page: "1-after-page.png", element: "1-after-element.png" },
    });
    // Shots never end up in a checkpoint (.inspa/ is ignored).
    expect(git(root, "ls-tree", "-r", "--name-only", s.checkpoints[1]!.sha)).not.toContain(".inspa");
  });

  it("skips quietly with a reason when there's no browser: the step still exists", async () => {
    const n = s.cur + 1;
    await captureStepShots({
      session: s,
      step: n,
      side: "before",
      url: "http://app/",
      browserStatus: () => ({ state: "unavailable", reason: "you're offline" }),
    });
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    const m = await captureStepShots({
      session: s,
      step: n,
      side: "after",
      url: "http://app/",
      sha: cp.sha,
      browserStatus: () => ({ state: "unavailable", reason: "you're offline" }),
    });
    expect(s.cur).toBe(1);
    expect(m.before).toMatchObject({ skipped: "no screenshot browser (you're offline)" });
    expect(m.after?.page).toBeUndefined();
    expect((await readStepShots(s))[0]?.after?.skipped).toContain("offline");
  });

  it("records a screenshotter failure or timeout as skipped, never throws", async () => {
    const failing: Screenshotter = async () => {
      throw new Error("net::ERR_CONNECTION_REFUSED at http://app/\nCall log: ...");
    };
    const m = await captureStepShots({ session: s, step: 1, side: "before", url: "http://app/", screenshot: failing });
    expect(m.before?.skipped).toBe("net::ERR_CONNECTION_REFUSED at http://app/");
    const slow: Screenshotter = () => new Promise(() => undefined);
    const t = await captureStepShots({ session: s, step: 1, side: "after", url: "http://app/", screenshot: slow, timeoutMs: 20 });
    expect(t.after?.skipped).toMatch(/took longer/);
  });

  it("keeps a page-only side when the element isn't on the page", async () => {
    const { shoot } = fakeShooter({ element: false });
    await step("v1\n", shoot);
    const [m] = await readStepShots(s);
    expect(m?.before).toMatchObject({ page: "1-before-page.png" });
    expect(m?.before?.element).toBeUndefined();
    expect(m?.before?.skipped).toBeUndefined();
  });

  it("drops shots whose step was undone and replaced, or rebuilt by dropping an earlier step", async () => {
    const { shoot } = fakeShooter();
    await step("v1\n", shoot);
    await step("v2\n", shoot);
    expect((await readStepShots(s)).map((m) => m.n)).toEqual([1, 2]);
    await undo(s);
    writeFileSync(join(root, "App.tsx"), "other\n");
    await checkpoint(s, { kind: "manual" }); // a new step 2 without shots
    expect((await readStepShots(s)).map((m) => m.n)).toEqual([1]);

    await step("x\n", shoot, undefined, "Extra.tsx"); // step 3, an independent file
    expect((await readStepShots(s)).map((m) => m.n)).toEqual([1, 3]);
    await dropStep(s, 2); // step 3 is rebuilt as a new step 2: its old shots no longer match
    expect((await readStepShots(s)).map((m) => m.n)).toEqual([1]);
  });

  it("ignores a step that never completed (before shots only)", async () => {
    const { shoot } = fakeShooter();
    await captureStepShots({ session: s, step: 1, side: "before", url: "http://app/", screenshot: shoot });
    expect(await readStepShots(s)).toEqual([]);
    await clearStepShots(s, 1);
    expect(existsSync(join(shotsDir(root, s.id), "1-before-page.png"))).toBe(false);
  });

  it("the default screenshotter runs when the shared browser is ready or being resolved by this shot (#1451), never during a download", async () => {
    expect(browserNotReady({ state: "ready", browser: "Chrome" })).toBeUndefined();
    expect(browserNotReady({ state: "checking" })).toBeUndefined();
    expect(browserNotReady({ state: "downloading", message: "..." })).toMatch(/downloading/);
    expect(browserNotReady({ state: "unknown" })).toMatch(/set up/);
    const m = await captureStepShots({
      session: s,
      step: 1,
      side: "before",
      url: "http://app/",
      browserStatus: () => ({ state: "unknown" }),
    });
    expect(m.before?.skipped).toMatch(/set up/);
  });

  it("sessionCompare: first 'before' page vs newest 'after' page up to the current step", async () => {
    const { shoot } = fakeShooter();
    await step("v1\n", shoot);
    await step("v2\n", shoot);
    const list = await readStepShots(s);
    expect(sessionCompare(list, 2)).toEqual({ before: "1-before-page.png", fromStep: 1, after: "2-after-page.png", toStep: 2 });
    expect(sessionCompare(list, 1)).toEqual({ before: "1-before-page.png", fromStep: 1, after: "1-after-page.png", toStep: 1 });
    expect(sessionCompare([], 3)).toEqual({});
    expect(readFileSync(join(shotsDir(root, s.id), "2-after-page.png"), "utf8")).toBe("page http://app/");
  });

  it("shotPath only accepts shot file names and session ids", () => {
    expect(shotPath(root, s.id, "1-after-page.png")).toBe(join(shotsDir(root, s.id), "1-after-page.png"));
    for (const bad of ["../x.png", "1.json", "1-after-page.png/..", "a-after-page.png", "1-mid-page.png"]) {
      expect(shotPath(root, s.id, bad)).toBeNull();
    }
    expect(shotPath(root, "../evil", "1-after-page.png")).toBeNull();
  });

  it("captureOptionShots (#671): one page shot per option, labels/summaries/picked in the step manifest", async () => {
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "variant", summary: "option B" });
    const { shoot, calls } = fakeShooter();
    const m = await captureOptionShots({
      session: s,
      step: 1,
      sha: cp.sha,
      options: [
        { letter: "a", label: "Option A", summary: "Calm", url: "http://a/" },
        { letter: "b", label: "Option B (Bold)", summary: "Loud", picked: true, url: "http://b/" },
        { letter: "../x", label: "bad", url: "http://evil/" },
      ],
      screenshot: shoot,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.map((r) => r.url)).toEqual(["http://a/", "http://b/"]);
    expect(m.options).toEqual([
      { letter: "a", label: "Option A", summary: "Calm", page: "1-option-a.png" },
      { letter: "b", label: "Option B (Bold)", summary: "Loud", picked: true, page: "1-option-b.png" },
    ]);
    expect(readFileSync(join(shotsDir(root, s.id), "1-option-b.png"), "utf8")).toBe("page http://b/");
    const [read] = await readStepShots(s);
    expect(read?.options).toHaveLength(2);
    expect(shotPath(root, s.id, "1-option-a.png")).toBe(join(shotsDir(root, s.id), "1-option-a.png"));
    expect(shotPath(root, s.id, "1-option-.png")).toBeNull();

    // A new step 1 clears the old option shots.
    await clearStepShots(s, 1);
    expect(existsSync(join(shotsDir(root, s.id), "1-option-a.png"))).toBe(false);
    expect(existsSync(join(shotsDir(root, s.id), "1.json"))).toBe(false);
  });

  it("captureOptionShots (#671): no browser or a failing screenshotter records why, never throws", async () => {
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "variant", summary: "option A" });
    const opts = { session: s, step: 1, sha: cp.sha, options: [{ letter: "a", label: "Option A", picked: true, url: "http://a/" }] };
    const none = await captureOptionShots({ ...opts, browserStatus: () => ({ state: "unknown" }) });
    expect(none.options).toEqual([{ letter: "a", label: "Option A", picked: true, skipped: "the screenshot browser wasn't set up yet" }]);
    const failed = await captureOptionShots({ ...opts, screenshot: async () => { throw new Error("boom"); } });
    expect(failed.options![0]!.skipped).toContain("boom");
    expect(failed.options![0]!.page).toBeUndefined();
  });
});

// Before / after capture ordering (#1369): an edit never waits for its screenshots, a before shot
// that could show the change is not kept, the after shot waits for the before side, an edit that
// made no step leaves nothing, and Drop / Undo take a change's shots with them.
const URL = "http://app/invoices";
const SELECTOR = '[data-inspa-src^="App.tsx:3:"]';

/** A screenshotter the test opens by hand: every call waits for `release()`, and the log says who ran when. */
function gatedShooter() {
  const log: string[] = [];
  const requests: Parameters<Screenshotter>[0] = [];
  const gates: Array<() => void> = [];
  const watchers: Array<() => void> = [];
  const shoot: Screenshotter = async (reqs) => {
    const r = reqs[0]!;
    const side = /-(before|after)-page\.png$/.exec(r.pageFile)![1]!;
    requests.push(r);
    log.push(`${side}:start`);
    await new Promise<void>((ok) => {
      gates.push(ok);
      for (const w of watchers.splice(0)) w();
    });
    writeFileSync(r.pageFile, `page ${side} ${readFileSync(join(root, "App.tsx"), "utf8").trim()}`);
    if (r.elementFile) writeFileSync(r.elementFile, `element ${side}`);
    log.push(`${side}:end`);
    return [r.pageFile, ...(r.elementFile ? [r.elementFile] : [])];
  };
  /**
   * Resolves once a shot is being taken and is waiting to be let through. It waits for the shot itself,
   * not for an amount of time, so it holds on a machine of any speed (#1590).
   */
  const started = async () => {
    while (!gates.length) await new Promise<void>((w) => watchers.push(w));
  };
  /** Let the oldest waiting shot finish, once one is waiting. */
  const release = async () => {
    await started();
    gates.shift()!();
  };
  return { shoot, log, requests, started, release, waiting: () => gates.length };
}

/** What the edit API passes as `dirty`: the step exists already, or the files differ from the checkpoint the edit started from. */
const dirtyFrom = (startCur: number) => async () => s.cur !== startCur || (await handEditedFiles(s)).length > 0;

/**
 * Give work that should NOT happen a chance to happen, before asserting that it did not. Only for such
 * negative checks: a slow machine can make them miss a defect, never fail. To wait for something that
 * should happen, wait for the thing itself (`g.started()`).
 */
const tick = () => new Promise((r) => setTimeout(r, 20));
const file = (name: string) => join(shotsDir(root, s.id), name);

describe("before / after capture ordering (#1369)", () => {
  it("starts the before shot with the edit and does not make the edit wait for it", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, selector: SELECTOR, screenshot: g.shoot, dirty: dirtyFrom(0) });
    // The call returned at once, with the shot not even asked for yet: its caller (the edit) goes on.
    // This is the half this unit can show. That the edit path itself does not wait is shown on the real
    // server, where an edit lands while its before shot is held open:
    // packages/cli/test/session-shots.integration.test.ts, "an edit does not wait for its before shot".
    expect(g.log).toEqual([]);
    let settled = false;
    void run.before.then(() => (settled = true));
    // The shot is then really taken, and the before side stays pending for as long as it is held open.
    await g.started();
    expect(g.log).toEqual(["before:start"]);
    expect(g.waiting()).toBe(1);
    expect(settled).toBe(false);
    // The shot finishes while the files are still untouched: it is kept, and it shows the old state.
    await g.release();
    const m = await run.before;
    expect(m?.before).toMatchObject({ page: "1-before-page.png", element: "1-before-element.png" });
    expect(readFileSync(file("1-before-page.png"), "utf8")).toBe("page before v0");
  });

  it("takes the after shot only once the before side has settled, even when the step lands first", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, selector: SELECTOR, screenshot: g.shoot });
    await g.started();
    // The edit lands while the before shot is still in flight.
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    const after = run.after(cp.sha);
    await tick();
    expect(g.log).toEqual(["before:start"]); // the after shot has not started
    await g.release();
    await g.release();
    const m = await after;
    expect(g.log).toEqual(["before:start", "before:end", "after:start", "after:end"]);
    expect(m).toMatchObject({ n: 1, sha: cp.sha, after: { page: "1-after-page.png", element: "1-after-element.png" } });
    expect(readFileSync(file("1-after-page.png"), "utf8")).toBe("page after v1");
  });

  it("does not keep a before shot that was taken after the files changed", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, selector: SELECTOR, screenshot: g.shoot, dirty: dirtyFrom(0) });
    await g.started();
    // A fast edit: the file is written before the shot is on disk, so the picture may show the change.
    writeFileSync(join(root, "App.tsx"), "v1\n");
    await g.release();
    const m = await run.before;
    expect(m?.before).toEqual({ skipped: BEFORE_TOO_LATE, at: expect.any(String) });
    expect(existsSync(file("1-before-page.png"))).toBe(false);
    expect(existsSync(file("1-before-element.png"))).toBe(false);
    // The after shot is still taken, and the step says why it has no before.
    const cp = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    const after = run.after(cp.sha);
    await g.release();
    await after;
    const [read] = await readStepShots(s);
    expect(read).toMatchObject({ before: { skipped: BEFORE_TOO_LATE }, after: { page: "1-after-page.png" } });
  });

  it("is too late too when the step already exists once the shot is on disk", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, screenshot: g.shoot, dirty: dirtyFrom(0) });
    await g.started();
    writeFileSync(join(root, "App.tsx"), "v1\n");
    await checkpoint(s, { kind: "prompt", prompt: "v1" }); // the files now equal the new checkpoint
    await g.release();
    expect((await run.before)?.before?.skipped).toBe(BEFORE_TOO_LATE);
  });

  it("uses the previous step's after shots as the before when they show the same state", async () => {
    const quick: Screenshotter = async (reqs) => {
      const r = reqs[0]!;
      writeFileSync(r.pageFile, `page ${readFileSync(join(root, "App.tsx"), "utf8").trim()}`);
      if (r.elementFile) writeFileSync(r.elementFile, `element ${r.selector}`);
      return [r.pageFile, ...(r.elementFile ? [r.elementFile] : [])];
    };
    const conditions = { width: 1280, height: 800, route: "/invoices" };
    const first = startStepShots({ session: s, step: 1, url: URL, selector: SELECTOR, conditions, screenshot: quick });
    await first.before;
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp1 = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    await first.after(cp1.sha);

    // Step 2 lands before its own before shot: step 1's after shots show exactly where it started.
    const g = gatedShooter();
    const late = { session: s, step: 2, url: URL, conditions, screenshot: g.shoot, dirty: async () => true, baseSha: cp1.sha };
    const same = startStepShots({ ...late, selector: SELECTOR });
    await g.release();
    expect((await same.before)?.before).toMatchObject({ page: "2-before-page.png", element: "2-before-element.png" });
    expect(readFileSync(file("2-before-page.png"), "utf8")).toBe("page v1");

    // Another element: the page is reused, the close-up is not (it shows a different element).
    const other = startStepShots({ ...late, selector: '[data-inspa-src^="App.tsx:9:"]' });
    await g.release();
    const before = (await other.before)?.before;
    expect(before?.page).toBe("2-before-page.png");
    expect(before?.element).toBeUndefined();

    // Another viewport, or a start that is not step 1's checkpoint: nothing to reuse.
    for (const changed of [{ conditions: { ...conditions, width: 390 } }, { baseSha: "0".repeat(40) }]) {
      const run = startStepShots({ ...late, selector: SELECTOR, ...changed });
      await g.release();
      expect((await run.before)?.before).toEqual({ skipped: BEFORE_TOO_LATE, at: expect.any(String) });
    }
  });

  it("leaves nothing behind when the edit made no step", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, selector: SELECTOR, screenshot: g.shoot });
    const gone = run.abandon(); // the edit failed while the before shot was still being taken
    await g.release();
    await gone;
    expect(g.log).toEqual(["before:start", "before:end"]);
    for (const f of ["1.json", "1-before-page.png", "1-before-element.png"]) expect(existsSync(file(f))).toBe(false);
    expect(await readStepShots(s)).toEqual([]);
  });

  it("shoots both sides in the conditions the change was made in, the element with 16px of context", async () => {
    const g = gatedShooter();
    const conditions = { width: 834, height: 1112, theme: "dark", route: "/invoices?state=empty" };
    const run = startStepShots({ session: s, step: 1, url: `${URL}?state=empty`, selector: SELECTOR, conditions, screenshot: g.shoot });
    await g.release();
    await run.before;
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    const after = run.after(cp.sha);
    await g.release();
    await after;
    expect(ELEMENT_SHOT_PAD).toBe(16);
    const same = { url: `${URL}?state=empty`, selector: SELECTOR, pad: 16, viewport: { width: 834, height: 1112 }, theme: "dark" };
    expect(g.requests[0]).toMatchObject(same);
    expect(g.requests[1]).toMatchObject(same);
    // Only the after side loads the page again: the before side is a shot of the page as it stands.
    expect(g.requests[0]!.fresh).toBeUndefined();
    expect(g.requests[1]!.fresh).toBe(true);
    const [read] = await readStepShots(s);
    expect(read).toMatchObject({ url: `${URL}?state=empty`, conditions });
  });

  it("lists a step whose after shot is still being taken only when asked to", async () => {
    const g = gatedShooter();
    const run = startStepShots({ session: s, step: 1, url: URL, screenshot: g.shoot });
    await g.release();
    await run.before;
    writeFileSync(join(root, "App.tsx"), "v1\n");
    const cp = await checkpoint(s, { kind: "prompt", prompt: "v1" });
    const after = run.after(cp.sha);
    await g.started();
    expect(await readStepShots(s)).toEqual([]);
    const [pending] = await readStepShots(s, new Set([1]));
    expect(pending).toMatchObject({ n: 1, before: { page: "1-before-page.png" } });
    expect(pending?.after).toBeUndefined();
    await g.release();
    await after;
    expect((await readStepShots(s))[0]?.after?.page).toBe("1-after-page.png");
  });

  it("Drop removes the change's shots and those of the steps rebuilt after it; Undo keeps the files for Redo", async () => {
    const quick: Screenshotter = async (reqs) => {
      writeFileSync(reqs[0]!.pageFile, "page");
      return [reqs[0]!.pageFile];
    };
    for (const [n, name] of [[1, "a.txt"], [2, "b.txt"]] as const) {
      const run = startStepShots({ session: s, step: n, url: URL, screenshot: quick });
      await run.before;
      writeFileSync(join(root, name), `${n}\n`);
      await run.after((await checkpoint(s, { kind: "prompt", prompt: name })).sha);
    }
    expect((await readStepShots(s)).map((m) => m.n)).toEqual([1, 2]);

    // Undo: step 2 is still a step (Redo brings it back), so its files stay; callers list steps up to `cur`.
    await undo(s);
    expect(s.cur).toBe(1);
    expect(existsSync(file("2-after-page.png"))).toBe(true);

    await dropStep(s, 1);
    await dropShotsFrom(s, 1);
    for (const f of ["1.json", "1-before-page.png", "1-after-page.png", "2.json", "2-before-page.png", "2-after-page.png"]) {
      expect(existsSync(file(f))).toBe(false);
    }
    expect(await readStepShots(s)).toEqual([]);
    // Nothing to remove is fine too.
    await dropShotsFrom(s, 1);
  });
});

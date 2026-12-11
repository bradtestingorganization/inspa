import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";

/** The answers below are shaped as cli `session-state.ts`, `api.ts` and `static-handoff.ts` build them. */
const step0 = { n: 0, kind: "manual", at: "2026-11-28T10:00:00.000Z" };
const step1 = {
  n: 1,
  kind: "prompt",
  prompt: "Make the header calmer",
  summary: "Softer header",
  src: "src/App.tsx:12",
  component: "Header",
  route: "/invoices",
  model: "default",
  elapsedMs: 4200,
  timing: { queuedAt: "2026-11-28T10:01:00.000Z", mode: "scoped", agentStartedMs: 12, doneMs: 4200 },
  files: ["src/App.tsx"],
  at: "2026-11-28T10:01:04.000Z",
};
const session = { id: "s1", name: "Invoice polish", cur: 1, steps: [step0, step1] };

const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

describe("session commands", () => {
  it("finds a command for every session route", () => {
    const names: Array<["GET" | "POST", string, string]> = [
      ["GET", "/api/session", "session.get"],
      ["POST", "/api/session/undo", "session.undo"],
      ["POST", "/api/session/star", "session.star"],
      ["GET", "/api/session/list", "session.list"],
      ["GET", "/api/session/overview", "session.overview"],
      ["GET", "/api/session/diff", "session.diff"],
      ["GET", "/api/session/shots", "session.shots"],
      ["GET", "/api/session/shots/s1/1-after-page.png", "session.shot"],
      ["POST", "/api/session/shots/warm", "session.warmShots"],
      ["GET", "/api/session/thread", "session.thread"],
      ["GET", "/api/session/thread/image", "session.threadImage"],
      ["GET", "/api/session/notes", "session.notes"],
      ["POST", "/api/session/notes", "session.addNote"],
      ["POST", "/api/session/notes/sync", "session.syncNotes"],
      ["POST", "/api/session/handoff", "handoff.session"],
      ["GET", "/api/session/check", "handoff.check"],
      ["POST", "/api/handoff", "handoff.variant"],
      ["GET", "/api/static/handoff", "handoff.staticStatus"],
      ["POST", "/api/static/handoff", "handoff.sendStatic"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("GET", "/api/session/undo")).toBeUndefined();
  });

  it("checks the session and its steps", () => {
    const get = cmd("GET", "/api/session");
    expect(get.response.safeParse({ session: null }).success).toBe(true);
    expect(get.response.safeParse({ session }).success).toBe(true);
    expect(get.response.safeParse({ session: { ...session, steps: [{ ...step1, kind: "rewrite" }] } }).success).toBe(false);
    expect(get.response.safeParse({ session: { ...session, steps: [{ ...step1, timing: { queuedAt: "x", mode: "fast" } }] } }).success).toBe(false);
  });

  it("checks the history actions", () => {
    const moved = { ok: true, files: ["src/App.tsx"], restored: ["src/App.tsx"], removed: [], session };
    expect(cmd("POST", "/api/session/undo").response.safeParse(moved).success).toBe(true);
    expect(cmd("POST", "/api/session/undo").response.safeParse({ ...moved, session: null }).success).toBe(false);

    const goto = cmd("POST", "/api/session/goto");
    expect(goto.request.safeParse({ n: 0 }).success).toBe(true);
    expect(goto.request.safeParse({ n: -1 }).success).toBe(false);
    expect(goto.request.safeParse({ n: 1.5 }).success).toBe(false);
    expect(cmd("POST", "/api/session/drop").request.safeParse({ n: 0 }).success).toBe(false);

    const revert = cmd("POST", "/api/session/revert");
    expect(revert.request.safeParse({ n: 2 }).success).toBe(true);
    expect(revert.request.safeParse({ steps: [1, 3] }).success).toBe(true);
    expect(revert.request.safeParse({}).success).toBe(false);
    expect(revert.response.safeParse({ ...moved, reverted: [1], step: 2 }).success).toBe(true);
    expect(revert.response.safeParse(moved).success).toBe(false);

    const rename = cmd("POST", "/api/session/rename");
    expect(rename.request.safeParse({ name: "  " }).success).toBe(false);
    expect(rename.response.safeParse({ ok: true, files: [], session: null }).success).toBe(true);

    const discard = cmd("POST", "/api/session/discard");
    expect(discard.response.safeParse({ ok: true, discarded: "s1", files: [], restored: [], removed: [], session: null }).success).toBe(true);

    const star = cmd("POST", "/api/session/star");
    expect(star.request.safeParse({ n: 1, reason: "the one the client liked" }).success).toBe(true);
    expect(star.request.safeParse({ n: 1, reason: null }).success).toBe(true);
    expect(star.request.safeParse({ n: 1 }).success).toBe(false);

    const checkpoint = cmd("POST", "/api/session/checkpoint");
    expect(checkpoint.request.safeParse({ summary: "Moved the CTA", src: null }).success).toBe(true);
    expect(checkpoint.request.safeParse({ prompt: "x" }).success).toBe(false);
  });

  it("checks the Sessions view", () => {
    const summary = { id: "s1", name: "Invoice polish", steps: 1, cur: 1, updatedAt: step1.at, current: true };
    expect(cmd("GET", "/api/session/list").response.safeParse({ sessions: [summary, { ...summary, forkedFrom: { id: "s0", step: 2 } }] }).success).toBe(true);
    const card = {
      ...summary,
      openable: true,
      changes: 1,
      screens: ["/invoices"],
      starred: [{ n: 1, title: "Make the header calmer", reason: "client pick" }],
      status: "in-review",
      label: "In review",
      branch: "inspa/invoice-polish",
      pr: { number: 12, url: "https://github.com/o/r/pull/12", checks: { state: "passing", total: 3, failed: 0 } },
      changedSinceHandoff: false,
      changesSinceHandoff: 0,
      check: { findings: 2, contrast: 0 },
    };
    const overview = cmd("GET", "/api/session/overview");
    expect(overview.response.safeParse({ sessions: [card] }).success).toBe(true);
    expect(overview.response.safeParse({ sessions: [{ ...card, status: "merged" }] }).success).toBe(false);
  });

  it("checks the diff, shots and thread", () => {
    const diff = cmd("GET", "/api/session/diff");
    expect(diff.request.safeParse({ exclude: "1,3" }).success).toBe(true);
    expect(diff.request.safeParse({ exclude: "1;3" }).success).toBe(false);
    expect(diff.response.safeParse({ diffs: [{ file: "src/App.tsx", status: "modified", diff: "@@ -1 +1 @@", added: 1, removed: 1, line: 1 }] }).success).toBe(
      true,
    );

    const shots = cmd("GET", "/api/session/shots");
    const fix = "Install Microsoft Edge or Google Chrome.";
    expect(shots.response.safeParse({ session: null, cur: 0, steps: [], compare: {}, fix }).success).toBe(true);
    const side = { page: "/api/session/shots/s1/1-after-page.png" };
    const answer = {
      session: "s1",
      cur: 1,
      steps: [
        { n: 1, before: { skipped: "no browser" }, after: side, conditions: { width: 1280, height: 800, route: "/" } },
        { n: 2, pending: true },
      ],
      compare: { after: side.page, toStep: 1 },
      fix,
    };
    expect(shots.response.safeParse(answer).success).toBe(true);
    expect(cmd("GET", "/api/session/shots/s1/1-after-page.png").response.safeParse(new Uint8Array([137, 80])).success).toBe(true);
    expect(cmd("POST", "/api/session/shots/warm").response.safeParse({ ok: true, warming: false }).success).toBe(true);

    const entry = {
      id: "t1",
      session: "s1",
      prompt: "Make the header calmer",
      selection: { src: "src/App.tsx:12:3", component: "Header" },
      status: "done",
      progress: ["Reading src/App.tsx"],
      files: ["src/App.tsx"],
      startedAt: step1.at,
      images: [{ mediaType: "image/png", ref: "t1/0", url: "/api/session/thread/image?entry=t1&i=0" }],
      step: 1,
    };
    const thread = cmd("GET", "/api/session/thread");
    expect(thread.response.safeParse({ session: "s1", entries: [entry] }).success).toBe(true);
    expect(thread.response.safeParse({ session: null, entries: [{ ...entry, status: "queued" }] }).success).toBe(false);
    expect(cmd("GET", "/api/session/thread/image").request.safeParse({ entry: "t1", i: "0" }).success).toBe(true);
  });

  it("checks designer notes", () => {
    const note = { id: "n1", n: 1, src: "src/App.tsx:12:3", text: "Too loud", at: step1.at };
    expect(cmd("GET", "/api/session/notes").response.safeParse({ notes: [note] }).success).toBe(true);
    const add = cmd("POST", "/api/session/notes");
    expect(add.request.safeParse({ src: note.src, text: note.text, route: "/" }).success).toBe(true);
    expect(add.request.safeParse({ src: note.src }).success).toBe(false);
    expect(add.response.safeParse({ ok: true, note, notes: [note] }).success).toBe(true);
    expect(cmd("POST", "/api/session/notes/update").request.safeParse({ id: "n1", resolved: true }).success).toBe(true);
    expect(cmd("POST", "/api/session/notes/delete").response.safeParse({ ok: true, notes: [] }).success).toBe(true);
    expect(cmd("POST", "/api/session/notes/sync").request.safeParse({ present: [1] }).success).toBe(false);
  });
});

describe("handoff commands", () => {
  const handoff = { branch: "inspa/invoice-polish", prUrl: null, screenshots: [], manualSteps: "1. git push", manualReason: "gh is not signed in" };

  it("checks the session handoff and its design check", () => {
    const h = cmd("POST", "/api/session/handoff");
    expect(h.request.safeParse({ exclude: [2], excludeNotes: ["n1"], commitPerStep: true }).success).toBe(true);
    expect(h.request.safeParse({ exclude: [0] }).success).toBe(false);
    expect(h.request.safeParse({ commitPerStep: "yes" }).success).toBe(false);
    expect(h.request.safeParse({ push: true }).success).toBe(true);
    expect(h.request.safeParse({ push: "yes" }).success).toBe(false);
    const pushed = {
      branch: "inspa/x",
      prUrl: null,
      screenshots: [],
      pushed: true,
      compareUrl: "https://github.com/a/b/compare/main...inspa/x",
      prTitle: "X",
      prBody: "Body",
    };
    expect(h.response.safeParse({ handoff: { ...pushed, steps: [], excluded: [], commits: ["abc"], promoted: [] }, kept: "inspa/x" }).success).toBe(true);
    const result = { ...handoff, steps: [{ n: 1 }], excluded: [2], commits: ["abc"], promoted: [] };
    expect(h.response.safeParse({ handoff: result, kept: result.branch }).success).toBe(true);
    expect(h.response.safeParse({ handoff, kept: handoff.branch }).success).toBe(false);

    const check = cmd("GET", "/api/session/check");
    expect(check.response.safeParse({ check: { error: "No tokens file" } }).success).toBe(true);
    const finding = { file: "app/src/App.tsx", line: 4, kind: "color", value: "#3a5bff", suggestion: "--color-primary", src: "src/App.tsx:3" };
    const contrast = { file: "app/src/App.css", line: 9, foreground: "#999", background: "#fff", ratio: 2.85, required: 4.5, large: false };
    expect(check.response.safeParse({ check: { findings: [finding], contrast: [contrast] } }).success).toBe(true);
  });

  it("checks the variant and HTML/CSS handoffs", () => {
    const v = cmd("POST", "/api/handoff");
    expect(v.request.safeParse({ id: "a" }).success).toBe(true);
    expect(v.request.safeParse({}).success).toBe(false);
    expect(v.response.safeParse({ handoff, kept: handoff.branch, uncommittedFiles: 2, uncommittedNote: "2 files" }).success).toBe(true);

    const status = cmd("GET", "/api/static/handoff");
    expect(status.response.safeParse({ static: false }).success).toBe(true);
    expect(status.response.safeParse({ static: true, engineersRepo: "acme/site", mode: "issue", pages: ["index.html"] }).success).toBe(true);
    expect(status.response.safeParse({ static: true }).success).toBe(false);

    const send = cmd("POST", "/api/static/handoff");
    expect(send.request.safeParse({ title: "New pricing page", to: "acme/site", pageNotes: { "index.html": "hero" } }).success).toBe(true);
    expect(send.request.safeParse({ title: "x", to: "" }).success).toBe(true);
    expect(send.request.safeParse({ title: "x", to: "not a repo" }).success).toBe(false);
    expect(send.request.safeParse({ title: " " }).success).toBe(false);
    expect(
      send.response.safeParse({ rel: "handoffs/2026-11-28-new-pricing", pushed: true, commit: "abc", url: "https://github.com/acme/site/issues/1" }).success,
    ).toBe(true);
  });
});

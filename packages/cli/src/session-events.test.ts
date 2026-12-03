// History on the event socket (#12): step.added from every step core records, step.moved from History's moves.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { EventFrameSchema, type EventFrame } from "@inspa/protocol";
import { createEventBus, type EventBus } from "./event-bus.js";
import { publishStepEvents } from "./session-events.js";
import { createSessionState, stepMovedEvent, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let bus: EventBus;
let state: SessionState;
let frames: EventFrame[];
let stop: () => void;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-events-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "note.txt"), "v0\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  bus = createEventBus();
  frames = [];
  // #879: `history.entry` follows every step.added asynchronously; session-history.test.ts covers it.
  bus.subscribe((f) => {
    if (f.kind !== "event" || f.event.type !== "history.entry") frames.push(f);
  });
  state = createSessionState(repo, { resume: false, events: bus });
  stop = publishStepEvents(bus, repo);
});

afterEach(async () => {
  stop();
  await rm(dir, { recursive: true, force: true });
});

const events = () => frames.map((f) => f.event);

describe("History on the event socket (#12)", () => {
  it("publishes step.added for a recorded step and step.moved for undo, redo and goto, each a valid frame", async () => {
    await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "v1\n");
    expect((await state.act("checkpoint", { summary: "Denser rows", prompt: "make the rows denser" })).status).toBe(200);
    const sessionId = state.current()!.id;
    expect(events()).toEqual([
      { type: "step.added", sessionId, step: expect.objectContaining({ n: 1, kind: "manual", summary: "Denser rows", prompt: "make the rows denser" }) },
    ]);

    expect((await state.act("undo")).status).toBe(200);
    expect((await state.act("redo")).status).toBe(200);
    expect((await state.act("goto", { n: 0 })).status).toBe(200);
    expect(events().slice(1)).toEqual([
      { type: "step.moved", sessionId, cur: 0, files: ["note.txt"] },
      { type: "step.moved", sessionId, cur: 1, files: ["note.txt"] },
      { type: "step.moved", sessionId, cur: 0, files: ["note.txt"] },
    ]);
    for (const f of frames) expect(EventFrameSchema.safeParse(f).success).toBe(true);
    const seqs = frames.map((f) => f.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("publishes step.added for steps core records outside History (an edit route's checkpoint), and a revert as a step", async () => {
    const s = await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "v1\n");
    await core.checkpoint(s, { kind: "text", prompt: "say v1", summary: "Text: v1" });
    expect((await state.act("revert", { n: 1 })).status).toBe(200);
    expect(events().map((e) => [e.type, "step" in e ? (e.step as { n: number; kind: string }) : undefined])).toEqual([
      ["step.added", expect.objectContaining({ n: 1, kind: "text" })],
      ["step.added", expect.objectContaining({ n: 2, kind: "revert" })],
    ]);
  });

  it("publishes nothing for a failed move, a rename, or a step in another project", async () => {
    await state.ensure();
    expect((await state.act("undo")).status).toBe(409);
    expect((await state.act("rename", { name: "Invoices" })).status).toBe(200);

    const other = path.join(dir, "other");
    await cp(repo, other, { recursive: true });
    const elsewhere = await core.createSession(other, { name: "Elsewhere" });
    await writeFile(path.join(other, "note.txt"), "other\n");
    await core.checkpoint(elsewhere, { kind: "manual", summary: "Elsewhere" });
    expect(frames).toEqual([]);
  });

  it("a step still lands when the bus refuses its event", async () => {
    const s = await state.ensure();
    const errors: unknown[] = [];
    stop();
    const refusing: EventBus = {
      ...bus,
      publish: () => {
        throw new Error("refused");
      },
    };
    stop = publishStepEvents(refusing, repo, (e) => errors.push(e));
    await writeFile(path.join(repo, "note.txt"), "v1\n");
    const cp1 = await core.checkpoint(s, { kind: "manual", summary: "Kept" });
    expect(cp1.summary).toBe("Kept");
    expect(s.cur).toBe(1);
    expect(errors).toHaveLength(1);
  });
});

describe("Reset to main over POST /api/session/goto { n: 0, discard: true }", () => {
  it("puts back the files, including an edit that never became a step, keeps a copy, and moves the canvas to the start", async () => {
    await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "v1\n");
    expect((await state.act("checkpoint", { summary: "v1" })).status).toBe(200);
    // Later edits with no step recorded: a plain goto 0 would refuse them as hand edits.
    await writeFile(path.join(repo, "note.txt"), "edited by hand, never recorded\n");
    expect((await state.act("goto", { n: 0 })).status).toBe(409);

    const r = await state.act("goto", { n: 0, discard: true });
    expect(r.status).toBe(200);
    const body = r.body as { ok: boolean; files: string[]; recovered?: string; session: { cur: number } };
    expect(body.files).toEqual(["note.txt"]);
    // (A Windows checkout with core.autocrlf writes CRLF: the line endings are the repo's, the text is v0.)
    expect((await readFile(path.join(repo, "note.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("v0\n");
    expect(body.session.cur).toBe(0);
    expect(body.recovered).toMatch(/^\.inspa\/recovered\/.+-reset$/);
    expect((await readFile(path.join(repo, body.recovered!, "note.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("edited by hand, never recorded\n");
    // The step is still in History.
    expect(state.current()!.checkpoints).toHaveLength(2);
  });

  it("with nothing to reset it succeeds and reports no files and no copy", async () => {
    await state.ensure();
    const r = await state.act("goto", { n: 0, discard: true });
    expect(r.status).toBe(200);
    expect((r.body as { files: string[]; recovered?: string }).files).toEqual([]);
    expect((r.body as { recovered?: string }).recovered).toBeUndefined();
  });
});

describe("stepMovedEvent (#12)", () => {
  const ok = (body: Record<string, unknown>) => ({ status: 200, body: { ok: true, ...body } });
  const session = { id: "s1", cur: 2, steps: [] };

  it("is a move for undo, redo, goto, drop, fork, switch, new and discard", () => {
    for (const action of ["undo", "redo", "goto", "drop", "fork", "switch", "new", "discard"])
      expect(stepMovedEvent(action, ok({ files: ["a.ts"], session }), { id: "s1", cur: 3 })).toEqual({
        type: "step.moved",
        sessionId: "s1",
        cur: 2,
        files: ["a.ts"],
      });
  });

  it("is nothing for steps added, non-moves, failures, no session left, or a canvas that did not move", () => {
    expect(stepMovedEvent("checkpoint", ok({ files: ["a.ts"], session }))).toBeUndefined();
    expect(stepMovedEvent("revert", ok({ files: ["a.ts"], session }))).toBeUndefined();
    expect(stepMovedEvent("star", ok({ files: [], session }))).toBeUndefined();
    expect(stepMovedEvent("rename", ok({ files: [], session }))).toBeUndefined();
    expect(stepMovedEvent("undo", { status: 409, body: { ok: false, reason: "nothing-to-undo" } })).toBeUndefined();
    expect(stepMovedEvent("discard", ok({ files: [], session: null }))).toBeUndefined();
    // Discarding another session leaves the canvas where it was.
    expect(stepMovedEvent("discard", ok({ files: [], session }), { id: "s1", cur: 2 })).toBeUndefined();
    // A new session moves the canvas even though no file changed.
    expect(stepMovedEvent("new", ok({ files: [], session: { id: "s2", cur: 0 } }), { id: "s1", cur: 2 })).toEqual({
      type: "step.moved",
      sessionId: "s2",
      cur: 0,
      files: [],
    });
  });

  it("caps files at what the event allows", () => {
    const files = Array.from({ length: 1200 }, (_, i) => `f${i}.ts`);
    const e = stepMovedEvent("goto", ok({ files, session })) as { files: string[] };
    expect(e.files).toHaveLength(1000);
  });
});

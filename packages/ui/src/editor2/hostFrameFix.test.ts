// E04 FR-8, Simple column: on a draft file a crashed frame gets one fix by itself before the card asks the designer
// (Decisions › Reliability, "one automatic retry"). Repo files keep Fix it as the designer's own.
import { createFramesStore, createRunsStore, type FrameFacts, type FramesStore, type RunsStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFrameFixer, type FrameFixer } from "./hostFrameFix.js";

const LIVE: FrameFacts = { states: [], current: null, viewport: 1280, theme: "light", status: { kind: "live" }, kind: "route" };
const CRASHED: FrameFacts["status"] = { kind: "crashed", message: "TypeError: items is undefined" };

const tick = () => new Promise((ok) => setTimeout(ok, 0));

function setStatus(frames: FramesStore, id: string, status: FrameFacts["status"]) {
  const s = frames.getState();
  s.mirror({ frames: { ...s.frames, [id]: { ...s.frames[id]!, status } } });
}

let fixer: FrameFixer | undefined;
afterEach(() => {
  fixer?.dispose();
  fixer = undefined;
  vi.useRealTimers();
});

function setup(opts: { draft?: boolean; agent?: boolean; settleMs?: number } = {}) {
  const frames = createFramesStore({ frames: { s1: LIVE } });
  const runs: RunsStore = createRunsStore();
  const fixes: string[] = [];
  const reloads: string[] = [];
  let n = 0;
  const fix = (id: string) => {
    fixes.push(id);
    runs.getState().add({ id: `run-${++n}`, prompt: `fix ${id}`, state: "queued", by: "solo", src: "src/App.tsx:1:1", at: Date.now() });
  };
  fixer = createFrameFixer({
    frames,
    runs,
    draftFile: () => opts.draft ?? true,
    canFix: () => opts.agent ?? true,
    fix,
    reload: (id) => reloads.push(id),
    settleMs: opts.settleMs ?? 50,
  });
  const fixOf = () => frames.getState().frames.s1?.fix;
  return { frames, runs, fixes, reloads, fixOf };
}

describe("a crashed frame's one fix by itself (FR-8 Simple)", () => {
  it("starts one fix run on a draft file and marks the frame as trying", async () => {
    const { frames, fixes, fixOf } = setup();
    setStatus(frames, "s1", CRASHED);
    await tick();
    expect(fixes).toEqual(["s1"]);
    expect(fixOf()).toBe("trying");
    // More crash reports for the same frame start nothing more.
    setStatus(frames, "s1", { ...CRASHED, message: "again" });
    await tick();
    expect(fixes).toEqual(["s1"]);
  });

  it("never on a repo file, nor without an agent", async () => {
    for (const opts of [{ draft: false }, { agent: false }]) {
      const { frames, fixes, fixOf } = setup(opts);
      setStatus(frames, "s1", CRASHED);
      await tick();
      expect(fixes).toEqual([]);
      expect(fixOf()).toBeUndefined();
      fixer?.dispose();
    }
  });

  it("a failed fix run marks the frame as tried, and no second fix starts", async () => {
    const { frames, runs, fixes, fixOf } = setup();
    setStatus(frames, "s1", CRASHED);
    await tick();
    runs.getState().patch("run-1", { state: "failed", error: "boom" });
    expect(fixOf()).toBe("tried");
    setStatus(frames, "s1", { ...CRASHED, message: "still" });
    await tick();
    expect(fixes).toEqual(["s1"]);
    expect(fixOf()).toBe("tried");
  });

  it("a landed fix loads the frame again; back live, the mark goes and a later crash gets its own fix", async () => {
    const { frames, runs, fixes, reloads, fixOf } = setup();
    setStatus(frames, "s1", CRASHED);
    await tick();
    runs.getState().patch("run-1", { state: "landed" });
    expect(reloads).toEqual(["s1"]);
    setStatus(frames, "s1", { kind: "live" });
    await tick();
    expect(fixOf()).toBeUndefined();
    await new Promise((ok) => setTimeout(ok, 80));
    expect(fixOf()).toBeUndefined();
    setStatus(frames, "s1", CRASHED);
    await tick();
    expect(fixes).toEqual(["s1", "s1"]);
  });

  it("a landed fix whose frame still crashes after the settle time counts as tried", async () => {
    const { frames, runs, fixOf } = setup({ settleMs: 30 });
    setStatus(frames, "s1", CRASHED);
    await tick();
    runs.getState().patch("run-1", { state: "landed" });
    expect(fixOf()).toBe("trying");
    await new Promise((ok) => setTimeout(ok, 60));
    expect(fixOf()).toBe("tried");
  });

  it("keeps the mark when the layout feed rewrites the frames live and the status feed puts the crash back", async () => {
    const { frames, fixes, fixOf } = setup();
    setStatus(frames, "s1", CRASHED);
    await tick();
    // hostFrames rewrites every frame live; hostFrameStatus restores the crash in the same task.
    frames.getState().mirror({ frames: { s1: { ...LIVE } } });
    setStatus(frames, "s1", CRASHED);
    await tick();
    expect(fixes).toEqual(["s1"]);
    expect(fixOf()).toBe("trying");
  });
});

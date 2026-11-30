/**
 * A crashed frame on a draft file gets one fix by itself (master doc › E04 Frames › "FR-8 Frame status", Simple
 * column: "In Simple the agent tries one fix by itself first. Plain sentences, no stack trace."; E14 SY-3 Runs row;
 * Decisions › Reliability, "one automatic retry"). The runs half is hostRuns.ts (#908); this is the frame half.
 *
 * When a frame's status turns crashed on a draft file and an agent is connected, the host starts the same run the
 * card's "Try to fix it" starts (FrameCommands.fixError, a fix run that never tries another by itself) and marks the
 * frame `fix: "trying"`: the card says "Trying one fix by itself…" with no button. When that run lands, the frame is
 * loaded again; if it comes back live the mark goes, and if it still crashes after {@link FIX_SETTLE_MS} (or the run
 * failed or stopped) the frame is marked `tried`: the card says the agent tried one fix and offers "Try to fix it".
 * One automatic fix per crash: a frame tries again by itself only after it has been live in between.
 *
 * Repo files (Pro) keep Fix it as the designer's own. The marks live in this tab only.
 */
import type { FrameFacts, FramesStore, RunsStore } from "@inspa/editor";
import { useEffect, useRef, useState } from "react";
import { frameIframe } from "./hostFrameMenu.js";

type Fix = NonNullable<FrameFacts["fix"]>;

/** How long a frame has, after its fix landed and it loaded again, to come back before the fix counts as tried. */
export const FIX_SETTLE_MS = 6000;

export interface FrameFixDeps {
  frames: FramesStore;
  runs: RunsStore;
  /** The open file is a draft (no repo): only then does the agent fix a frame by itself. */
  draftFile: () => boolean;
  /** An agent can take a run now (signed in, or the fake agent). */
  canFix: () => boolean;
  /** Starts the frame's fix run (the card's "Try to fix it"). */
  fix: (frameId: string) => void;
  /** Loads the frame again, so a fixed screen shows (or crashes again). */
  reload: (frameId: string) => void;
  settleMs?: number;
}

interface Entry {
  phase: Fix;
  runId?: string;
  timer?: ReturnType<typeof setTimeout>;
}

/** The ended states of a run: its fix is over. */
const ENDED = new Set(["landed", "failed", "stopped"]);

export interface FrameFixer {
  /** Looks at the frames again (a dependency like the depth or the agent changed). */
  check(): void;
  dispose(): void;
}

export function createFrameFixer(deps: FrameFixDeps): FrameFixer {
  const { frames, runs, settleMs = FIX_SETTLE_MS } = deps;
  const entries = new Map<string, Entry>();
  let disposed = false;

  /** Writes each frame's mark into its facts; nothing when every mark is already there. */
  const apply = () => {
    const s = frames.getState();
    let changed = false;
    const out: Record<string, FrameFacts> = {};
    for (const [id, f] of Object.entries(s.frames)) {
      const want = entries.get(id)?.phase;
      if (f.fix === want) out[id] = f;
      else {
        const { fix: _old, ...rest } = f;
        out[id] = want ? { ...rest, fix: want } : rest;
        changed = true;
      }
    }
    if (changed) s.mirror({ frames: out });
  };

  const tried = (id: string) => {
    const e = entries.get(id);
    if (!e || e.phase === "tried") return;
    if (e.timer) clearTimeout(e.timer);
    entries.set(id, { phase: "tried" });
    apply();
  };

  const start = (id: string) => {
    const before = new Set(runs.getState().runs.map((r) => r.id));
    entries.set(id, { phase: "trying" });
    deps.fix(id);
    const run = runs.getState().runs.find((r) => !before.has(r.id));
    if (!run) {
      // The fix couldn't start (no frame, no agent): the designer's button stays, with no claim that anything was tried.
      entries.delete(id);
      return;
    }
    entries.get(id)!.runId = run.id;
  };

  const check = () => {
    if (disposed) return;
    const facts = frames.getState().frames;
    for (const [id, e] of [...entries]) {
      if (facts[id]?.status.kind === "crashed") continue;
      // Live again (or gone): the fix worked, or the frame went away. A later crash gets its own one fix.
      if (e.timer) clearTimeout(e.timer);
      entries.delete(id);
    }
    if (deps.draftFile() && deps.canFix()) {
      for (const [id, f] of Object.entries(facts)) {
        if (f.status.kind === "crashed" && !entries.has(id)) start(id);
      }
    }
    apply();
  };

  const onRuns = () => {
    if (disposed) return;
    const list = runs.getState().runs;
    for (const [id, e] of entries) {
      if (e.phase !== "trying" || !e.runId || e.timer) continue;
      const run = list.find((r) => r.id === e.runId);
      if (!run || run.state === "failed" || run.state === "stopped") tried(id);
      else if (ENDED.has(run.state)) {
        // Landed: load the frame again and give it a moment to come back live.
        deps.reload(id);
        e.timer = setTimeout(() => {
          e.timer = undefined;
          if (frames.getState().frames[id]?.status.kind === "crashed") tried(id);
        }, settleMs);
      }
    }
  };

  // After the write settles: the layout feed rewrites every frame live and hostFrameStatus puts the crash back in the
  // same task, so a crash is never read as "live again" in between.
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      check();
    });
  };
  const offFrames = frames.subscribe((s, prev) => {
    if (s.frames !== prev.frames) later();
  });
  const offRuns = runs.subscribe(onRuns);
  check();

  return {
    check,
    dispose() {
      disposed = true;
      offFrames();
      offRuns();
      for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
      entries.clear();
    },
  };
}

/** Loads a frame's page again: its iframe's address set anew (the app may be on another origin). */
export function reloadFrame(frameId: string, root: Document = document): void {
  const el = frameIframe(root, frameId);
  if (el?.src) el.src = el.src;
}

/** Keeps a draft file's crashed frames on their one fix by themselves (FR-8 Simple). */
export function useHostFrameFix(
  frames: FramesStore,
  runs: RunsStore,
  fix: ((frameId: string) => void) | undefined,
  draftFile: boolean,
  canFix: boolean,
): void {
  const now = useRef({ draftFile, canFix });
  now.current = { draftFile, canFix };
  const [fixer, setFixer] = useState<FrameFixer | null>(null);
  useEffect(() => {
    if (!fix) return;
    const f = createFrameFixer({
      frames,
      runs,
      draftFile: () => now.current.draftFile,
      canFix: () => now.current.canFix,
      fix,
      reload: (id) => reloadFrame(id),
    });
    setFixer(f);
    return () => f.dispose();
  }, [frames, runs, fix]);
  // The depth or the agent changed: a crash that was waiting on them gets its fix now. The marks so far are kept.
  useEffect(() => fixer?.check(), [fixer, draftFile, canFix]);
}

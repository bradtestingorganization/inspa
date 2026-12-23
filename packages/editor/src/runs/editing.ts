/**
 * The canvas signals for runs (V3-09 Runs): which frames wear the agent aura (`[data-testid="editing-live"]`), their
 * agent tags (`[data-testid="agent-tag"]`), and which frame headers show the spinner (`workingFrames`).
 *
 * A run on an element touches that frame (via selection or `frameSrcs`); a run on a file touches every frame whose
 * source list includes that file; a run on a screen touches the frames at its `route`. Locked elements never draw an
 * aura or spinner. Option frames (`option-*`) never steal a run's aura via route fallback.
 */
import { dur } from "@inspa/kit/motion";
import { isLocked } from "../overlay/locks.js";
import type { ElementRef } from "../overlay/selection.js";
import type { Frame } from "../doc.js";
import { holdsNow, runWho } from "./hold-geometry.js";
import { washTargets } from "./landed.js";
import type { Run } from "./store.js";

/** How long the landed (green) or failed (red) phase stays visible for legacy queries (`PULSE_MS`). */
export const PULSE_MS = 900;

/** Aura drift periods (V3-09 MO-RN-2, MO-RN-5). */
export const AURA_WORK_MS = 3200;
export const AURA_WAIT_MS = 6000;
/** Aura drain duration on land / stop / fail (V3-09 MO-RN-9). */
export const DRAIN_MS = dur[4];

export type EditPhase = "working" | "waiting" | "landed" | "failed";

export interface EditTarget {
  key: string;
  run: Run;
  phase: EditPhase;
  /** The element targeted, or null for a whole frame. */
  el: ElementRef | null;
  frameId: string;
  /** The name for announcements/tags: the element's, else the frame's. */
  name: string;
}

export interface AgentTag {
  runId: string;
  agent: string;
  /** Element, file, or target phrase shown beside the agent name (no git words). */
  target: string;
  step?: number;
  parts?: number;
  state: "working" | "waiting";
  simple?: boolean;
  /** RN-4: whose run, "You" or the teammate's name; empty when that isn't known. */
  who?: string;
  /** RN-4: a teammate's initial for the chip's avatar; null on your own runs. */
  avatar?: string | null;
}

export interface FrameAuraTarget {
  frameId: string;
  phase: "working" | "waiting";
  agent: string;
  periodMs: number;
  dim: boolean;
  tags: AgentTag[];
}

/** Strips trailing `:line[:col]` from an `inspa-src` string so file paths compare cleanly. */
export function fileOf(src: string): string {
  return src.replace(/:\d+(?::\d+)?$/, "");
}

function sameFile(a: string, b: string): boolean {
  const fa = fileOf(a);
  const fb = fileOf(b);
  if (!fa || !fb) return false;
  if (fa === fb) return true;
  return fa.endsWith(`/${fb}`) || fb.endsWith(`/${fa}`);
}

function phaseOf(run: Run, now: number): EditPhase | null {
  if (holdsNow(run)) return "working";
  if ((run.state === "running" || run.state === "landing") && (run.needs || run.question || run.options)) {
    return "waiting";
  }
  const ended = run.endedAt !== undefined && now - run.endedAt < PULSE_MS;
  if (run.state === "landed" && ended) return "landed";
  if (run.state === "failed" && ended) return "failed";
  return null;
}

function runFiles(run: Run): string[] {
  const out: string[] = [];
  if (run.src) out.push(fileOf(run.src));
  if (run.file) out.push(fileOf(run.file));
  if (run.changed) for (const f of run.changed) out.push(fileOf(f));
  return out;
}

/**
 * The frames an open run's plan names (#1134): the live screens at its planned routes, every live screen for `*`.
 * Empty when the run has no plan yet.
 */
export function plannedFrames(run: Pick<Run, "planned">, frames: readonly Frame[]): Frame[] {
  const screens = run.planned?.screens ?? [];
  if (!screens.length) return [];
  const all = screens.includes("*");
  return frames.filter((f) => !f.draft && !f.id.startsWith("option-") && !!f.route && (all || screens.includes(f.route)));
}

function tagTargetFor(run: Run, el: ElementRef | null): string {
  if (el?.name) return el.name;
  if (run.file) return run.file.split(/[\\/]/).pop() || run.file;
  if (run.src) return fileOf(run.src).split(/[\\/]/).pop() || fileOf(run.src);
  return "";
}

/** What each run is editing at `now`: element runs by selection, screen runs by route; locked elements never. */
export function editingTargets(
  runs: readonly Run[],
  selection: readonly ElementRef[],
  frames: readonly Frame[],
  now: number,
  locks: readonly string[] = [],
  keyOf?: (src: string) => string,
): EditTarget[] {
  return runs.flatMap((run): EditTarget[] => {
    const phase = phaseOf(run, now);
    if (!phase) return [];
    const els = (run.scope === "screen" ? [] : washTargets(run, selection)).filter((el) => !isLocked(locks, el.src, keyOf));
    if (els.length) return els.map((el) => ({ key: `${run.id}:${el.frameId}:${el.src}#${el.nth}`, run, phase, el, frameId: el.frameId, name: el.name }));
    const planned = plannedFrames(run, frames);
    if (planned.length) return planned.map((f) => ({ key: `${run.id}:${f.id}`, run, phase, el: null, frameId: f.id, name: f.name }));
    if (!run.route) return [];
    return frames
      .filter((f) => !f.draft && f.route === run.route && !f.id.startsWith("option-"))
      .map((f) => ({ key: `${run.id}:${f.id}`, run, phase, el: null, frameId: f.id, name: f.name }));
  });
}

/**
 * Per-frame aura targets (V3-09 T-RN-03): one aura per frame even when two runs touch it; two runs on one frame
 * yield two stacked agent tags; aura drifts in 3.2 s while any run on it works, 6 s (dimmed) when waiting.
 */
export function frameAuras(
  runs: readonly Run[],
  selection: readonly ElementRef[],
  frames: readonly Frame[],
  frameSrcs: Readonly<Record<string, readonly string[]>> = {},
  locks: readonly string[] = [],
  keyOf?: (src: string) => string,
  you: string | null = null,
): FrameAuraTarget[] {
  const byFrame = new Map<string, { working: boolean; agents: string[]; tags: AgentTag[] }>();
  const touch = (frameId: string, run: Run, phase: "working" | "waiting", el: ElementRef | null) => {
    let entry = byFrame.get(frameId);
    if (!entry) {
      entry = { working: false, agents: [], tags: [] };
      byFrame.set(frameId, entry);
    }
    if (phase === "working") entry.working = true;
    const agent = run.agent ?? "Claude";
    if (!entry.agents.includes(agent)) entry.agents.push(agent);
    if (!entry.tags.some((t) => t.runId === run.id)) {
      entry.tags.push({
        runId: run.id,
        agent,
        target: tagTargetFor(run, el),
        ...(run.step !== undefined ? { step: run.step } : {}),
        ...(run.parts !== undefined ? { parts: run.parts } : {}),
        state: phase,
        ...runWho(run, you),
      });
    }
  };

  const frameMap = new Map(frames.map((f) => [f.id, f]));
  for (const run of runs) {
    const phase = phaseOf(run, 0);
    if (phase !== "working" && phase !== "waiting") continue;
    if (run.src && isLocked(locks, run.src, keyOf)) continue;

    const matchedIds = new Set<string>();
    const files = runFiles(run);

    // 1. Match frames whose live `frameSrcs` include a file/source touched by this run.
    if (files.length && run.scope !== "screen") {
      for (const f of frames) {
        if (f.id.startsWith("option-")) continue;
        const srcs = frameSrcs[f.id];
        if (!srcs?.length) continue;
        if (srcs.some((s) => files.some((rf) => sameFile(s, rf)))) {
          matchedIds.add(f.id);
          const selEl = selection.find((e) => e.frameId === f.id && (!run.src || sameFile(e.src, run.src))) ?? null;
          touch(f.id, run, phase, selEl);
        }
      }
    }

    // 2. Match frames via selected element matching `run.src` (e.g. draft frames or before `frameSrcs` arrives).
    if (run.scope !== "screen") {
      for (const el of washTargets(run, selection)) {
        if (isLocked(locks, el.src, keyOf) || matchedIds.has(el.frameId)) continue;
        const f = frameMap.get(el.frameId);
        if (!f || f.id.startsWith("option-")) continue;
        matchedIds.add(el.frameId);
        touch(el.frameId, run, phase, el);
      }
    }

    // 3. An open run's plan (#1134): the screens it says it will change.
    for (const f of plannedFrames(run, frames)) {
      if (matchedIds.has(f.id)) continue;
      matchedIds.add(f.id);
      touch(f.id, run, phase, null);
    }

    // 4. Fallback by route for screen-scoped runs or runs with no file/source match yet.
    if (matchedIds.size === 0 && run.route) {
      for (const f of frames) {
        if (!f.draft && f.route === run.route && !f.id.startsWith("option-")) {
          matchedIds.add(f.id);
          touch(f.id, run, phase, null);
        }
      }
    }
  }

  return [...byFrame.entries()].map(([frameId, data]) => {
    const phase: "working" | "waiting" = data.working ? "working" : "waiting";
    return {
      frameId,
      phase,
      agent: data.agents[0] ?? "Claude",
      periodMs: phase === "working" ? AURA_WORK_MS : AURA_WAIT_MS,
      dim: phase === "waiting",
      tags: data.tags,
    };
  });
}

/** The ids of the frames something is working in now: their headers show the spinner. */
export function workingFrames(targets: readonly EditTarget[]): Set<string> {
  return new Set(targets.filter((t) => t.phase === "working").map((t) => t.frameId));
}

/** The polite announcement: "Claude is editing Invoices", or how it ended. */
export function editingSay(t: EditTarget): string {
  const who = t.run.agent ?? "Claude";
  if (t.phase === "working") return `${who} is editing ${t.name}`;
  return t.phase === "landed" ? `${who} finished editing ${t.name}` : `${who} couldn't finish editing ${t.name}`;
}

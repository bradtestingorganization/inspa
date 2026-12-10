/**
 * Chain editing (#207): the earlier steps of a design session, handed to the agent
 * with each follow-up prompt so "bigger", "a bit less" or "now do the same to the
 * footer" work without the designer re-explaining.
 *
 * `EditHistory` is an in-memory list of this server run's completed edits. When a
 * persisted session (#204) is wired into the server, its checkpoints can feed the
 * same `EditHistoryStep` shape instead. `capHistory` keeps what reaches the agent
 * small: newest first, at most `MAX_HISTORY_BYTES` in total, diffs trimmed first.
 */
import type { EditHistoryStep } from "./adapter.js";
import type { FileDiff } from "@inspa/protocol";

/** Total budget for the history block, in UTF-8 bytes. */
export const MAX_HISTORY_BYTES = 4096;
/** How many steps `EditHistory` keeps (the byte cap usually bites first). */
export const MAX_HISTORY_STEPS = 20;
/** Longest prompt / summary kept per step. */
const MAX_TEXT = 400;
const TRIMMED = "\n… (diff trimmed)";

const bytes = (s: string | undefined): number => (s ? Buffer.byteLength(s, "utf8") : 0);

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Cut `s` to at most `max` UTF-8 bytes, at a line break when there is one. */
function cutBytes(s: string, max: number): string {
  if (bytes(s) <= max) return s;
  let out = Buffer.from(s, "utf8").subarray(0, Math.max(0, max)).toString("utf8");
  if (out.endsWith("�")) out = out.slice(0, -1); // a split multi-byte character
  const nl = out.lastIndexOf("\n");
  return nl > 0 ? out.slice(0, nl) : out;
}

/** Bytes a step costs, not counting its diff. */
function baseSize(step: EditHistoryStep): number {
  return bytes(step.prompt) + bytes(step.src) + bytes(step.component) + bytes(step.summary) + bytes(step.files.join(", "));
}

/** Bytes a step costs in total (what `capHistory` counts). */
export function historyStepSize(step: EditHistoryStep): number {
  return baseSize(step) + bytes(step.diff);
}

/**
 * Keep the newest steps that fit in `maxBytes` (input and output are newest first).
 * A step that doesn't fit whole keeps a trimmed diff, or none; once even a step
 * without its diff doesn't fit, it and every older step are dropped.
 */
export function capHistory(steps: readonly EditHistoryStep[], maxBytes = MAX_HISTORY_BYTES): EditHistoryStep[] {
  const out: EditHistoryStep[] = [];
  let left = maxBytes;
  for (const step of steps) {
    const base = baseSize(step);
    if (base > left) break;
    left -= base;
    const { diff, ...rest } = step;
    const kept: EditHistoryStep = { ...rest };
    if (diff) {
      if (bytes(diff) <= left) kept.diff = diff;
      else if (left > bytes(TRIMMED) + 40) kept.diff = cutBytes(diff, left - bytes(TRIMMED)) + TRIMMED;
      left -= bytes(kept.diff);
    }
    out.push(kept);
  }
  return out;
}

/** Build a history step from a finished edit. */
export function historyStep(input: {
  prompt: string;
  src?: string;
  component?: string;
  files: readonly string[];
  summary?: string;
  /** Only `file` and `diff` are read. */
  diffs?: readonly Pick<FileDiff, "file" | "diff">[];
}): EditHistoryStep {
  const step: EditHistoryStep = { prompt: clip(input.prompt.trim(), MAX_TEXT), files: [...input.files] };
  if (input.src) step.src = input.src;
  if (input.component) step.component = input.component;
  const summary = input.summary?.trim();
  if (summary) step.summary = clip(summary, MAX_TEXT);
  const diff = (input.diffs ?? [])
    .filter((d) => d.diff)
    .map((d) => `--- ${d.file}\n${d.diff.trimEnd()}`)
    .join("\n");
  if (diff) step.diff = cutBytes(diff, MAX_HISTORY_BYTES);
  return step;
}

/** This server run's edits, for chain editing. */
export class EditHistory {
  private readonly items: EditHistoryStep[] = []; // oldest first

  constructor(private readonly maxSteps = MAX_HISTORY_STEPS) {}

  get size(): number {
    return this.items.length;
  }

  add(step: EditHistoryStep): void {
    this.items.push(step);
    if (this.items.length > this.maxSteps) this.items.splice(0, this.items.length - this.maxSteps);
  }

  /** Forget the newest step (it was undone). */
  pop(): EditHistoryStep | undefined {
    return this.items.pop();
  }

  /** Start fresh. */
  clear(): void {
    this.items.length = 0;
  }

  /** The newest prompt, for "Refining: …". */
  last(): EditHistoryStep | undefined {
    return this.items[this.items.length - 1];
  }

  /** Newest first, capped for the agent. */
  forAgent(maxBytes = MAX_HISTORY_BYTES): EditHistoryStep[] {
    return capHistory([...this.items].reverse(), maxBytes);
  }
}

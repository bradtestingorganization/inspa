/**
 * Queued edits (#733): while an agent edit runs, the designer can point at another element,
 * describe the change and send it. The prompt waits here with its selection context (the
 * element(s), reference images) and runs as its own edit (its own History step) once the
 * running one ends, in queue order. Edits run one at a time, so a queued edit on the same file
 * starts only after the earlier one has written its change: no two agents write at once.
 */
import type { PromptImage } from "./images.js";
import type { ThreadSelection } from "./threadModel.js";

export interface QueuedEdit {
  /** `q1`, `q2`, … (this tab only; the server never sees queued edits). */
  id: string;
  prompt: string;
  selection: ThreadSelection;
  /** Reference images (#269) attached when it was queued. */
  images?: PromptImage[];
}

export type EditQueue = QueuedEdit[];

/** Most prompts that can wait at once; more is almost certainly a mistake (a stuck key). */
export const MAX_QUEUED = 20;

/** The queue with `item` at the end (unchanged when it is full). */
export function enqueue(q: EditQueue, item: QueuedEdit): EditQueue {
  if (q.length >= MAX_QUEUED) return q;
  return [...q, item];
}

/** The queue without `id`. */
export function removeQueued(q: EditQueue, id: string): EditQueue {
  return q.some((e) => e.id === id) ? q.filter((e) => e.id !== id) : q;
}

/** Move `id` one place earlier (`-1`) or later (`1`); unchanged at either end. */
export function moveQueued(q: EditQueue, id: string, dir: -1 | 1): EditQueue {
  const i = q.findIndex((e) => e.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= q.length) return q;
  const out = q.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** The next edit to run and the rest of the queue, or null when it is empty. */
export function takeNext(q: EditQueue): { next: QueuedEdit; rest: EditQueue } | null {
  const [next, ...rest] = q;
  return next ? { next, rest } : null;
}

/** The source files an edit's selection points at (`src/a.tsx:3:5` → `src/a.tsx`). */
export function selectionFiles(sel: ThreadSelection): string[] {
  const srcs = [sel.src, sel.definition, ...(sel.also ?? []).map((a) => a.src)];
  const files = srcs.filter((s): s is string => typeof s === "string" && s.length > 0).map(fileOf);
  return [...new Set(files)];
}

function fileOf(src: string): string {
  const m = /^(.*?)(?::\d+)+$/.exec(src);
  return m ? m[1]! : src;
}

/**
 * Why a queued edit waits, for its row: on the same file as the running edit (or an earlier
 * queued one), it says so, since it will start from that edit's result.
 */
export function waitReason(q: EditQueue, id: string, running: ThreadSelection | null): string {
  const i = q.findIndex((e) => e.id === id);
  if (i < 0) return "";
  const mine = new Set(selectionFiles(q[i]!.selection));
  const earlier = [...(running ? [running] : []), ...q.slice(0, i).map((e) => e.selection)];
  const shared = earlier.flatMap(selectionFiles).find((f) => mine.has(f));
  if (shared) return `Runs after the earlier edit to ${shared} lands`;
  return i === 0 ? "Runs when the current edit ends" : `Runs after #${i}`;
}

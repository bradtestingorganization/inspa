/**
 * Parallel multi-select (#1367): a change on elements in several files runs as one agent call per
 * file, at the same time. This is the UI's model of those calls: what each one is doing while the
 * change runs (from the stream's `group` and `agent-output` events) and what each one did (from
 * the `groups` of the `done` event). Pure, no React.
 */
import type { EditStreamEvent } from "./api/edit.js";

/** One agent call of a running or finished change: one source file. */
export interface EditGroup {
  /** The call's source file, root-relative. */
  file: string;
  /** How many of the selected elements are in it. */
  elements: number;
  state: "queued" | "running" | "done" | "failed";
  /** The latest thing the call said while running, e.g. `Edited src/Button.tsx`. */
  step?: string;
  /** Why it failed. */
  error?: string;
}

/** `Button.tsx` from `src/components/Button.tsx`. */
export function fileName(file: string): string {
  return file.split("/").pop() || file;
}

const STATES: ReadonlySet<string> = new Set(["queued", "running", "done", "failed"]);

/**
 * The calls after one stream event. A `group` event sets its call's state (and makes room for
 * the calls it counts); an `agent-output` event with `group` becomes that call's latest step.
 * Any other event leaves `groups` as it is (the same array).
 */
export function applyGroupEvent(groups: EditGroup[] | undefined, e: EditStreamEvent): EditGroup[] | undefined {
  if (e.type === "group" && typeof e.index === "number" && typeof e.file === "string" && typeof e.state === "string" && STATES.has(e.state)) {
    const next = [...(groups ?? [])];
    const prev = next[e.index];
    next[e.index] = {
      file: e.file,
      elements: typeof e.elements === "number" && e.elements > 0 ? e.elements : (prev?.elements ?? 1),
      state: e.state as EditGroup["state"],
      ...(prev?.step && e.state !== "queued" ? { step: prev.step } : {}),
      ...(e.state === "failed" && e.message ? { error: e.message } : {}),
    };
    // A sparse list (an event was missed) is filled so every row can render.
    for (let i = 0; i < next.length; i++) next[i] ??= { file: "", elements: 1, state: "queued" };
    return next;
  }
  if (e.type === "agent-output" && e.group && typeof e.group.index === "number" && e.event?.message) {
    const prev = groups?.[e.group.index];
    if (!groups || !prev || prev.step === e.event.message) return groups;
    const next = [...groups];
    next[e.group.index] = { ...prev, step: e.event.message };
    return next;
  }
  return groups;
}

/** The calls of a finished change, from the `groups` of its `done` event (untrusted JSON). */
export function parseGroupResults(v: unknown): EditGroup[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: EditGroup[] = [];
  for (const raw of v as unknown[]) {
    const g = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof g.file !== "string" || !g.file) continue;
    const failed = g.ok === false;
    out.push({
      file: g.file,
      elements: typeof g.elements === "number" && g.elements > 0 ? g.elements : 1,
      state: failed ? "failed" : "done",
      ...(failed && typeof g.error === "string" && g.error ? { error: g.error } : {}),
    });
  }
  return out.length > 1 ? out : undefined;
}

/** What a call's row says after its file name. */
export function groupStepLabel(g: EditGroup): string {
  if (g.state === "queued") return "Waiting";
  if (g.state === "failed") return g.error ? `Failed: ${g.error}` : "Failed";
  if (g.state === "done") return "Done";
  return g.step ?? "Starting";
}

/** `2 of 3 files changed. Left unchanged: Button.tsx.` */
export function partialNote(groups: readonly EditGroup[]): string {
  const failed = groups.filter((g) => g.state === "failed");
  const landed = groups.length - failed.length;
  return `${landed} of ${groups.length} files changed. Left unchanged: ${failed.map((g) => fileName(g.file)).join(", ")}.`;
}

/** True when some call of a finished change failed and the others landed. */
export function isPartial(groups: readonly EditGroup[] | undefined): boolean {
  return !!groups && groups.some((g) => g.state === "failed") && groups.some((g) => g.state === "done");
}

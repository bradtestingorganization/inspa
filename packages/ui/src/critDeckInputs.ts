/**
 * What the crit deck (./critDeckModel.ts, P1-6) is made from, read off the canvas: which screens (a selection in canvas
 * order; a flow's are `flowScreens`, in flow order), the options asked on them (each screen's options board, as the canvas draws it) and
 * where a comment pasted back is pinned as a designer note.
 *
 * Pure: no React, no fetch, so the old canvas (Home.tsx) and the new shell (E00) build the same deck from the same
 * inputs.
 */
import type { BoardState } from "./App.js";
import { boardFrames } from "./CanvasOptions.js";
import type { Screen, WorkspaceDoc } from "./canvasModel.js";
import type { CritOptionSet } from "./critDeckModel.js";

/**
 * Each screen's option set, from its options board: the same letters and names as the option frames on the canvas
 * (`boardFrames`), so an option slide's "B" is the canvas's B. Options still being written (a pending board) are
 * `writing`, ones that failed to start are `failed`; a plan still being reviewed has no set yet.
 */
export function critOptionSets(boards: Readonly<Record<string, BoardState | undefined>>): Record<string, CritOptionSet> {
  const out: Record<string, CritOptionSet> = {};
  for (const [id, b] of Object.entries(boards)) {
    if (!b || (b.kind !== "pending" && b.kind !== "ready")) continue;
    const frames = boardFrames(b);
    if (!frames?.length) continue;
    out[id] = {
      prompt: b.prompt ?? "",
      options: frames.map((f) => ({
        letter: f.letter,
        name: f.name,
        ...(f.summary ? { summary: f.summary } : {}),
        state: b.kind === "pending" || !f.url ? "writing" : f.error ? "failed" : "ready",
      })),
    };
  }
  return out;
}

/** The selected screens, in canvas order (the canvas's own order of screens); ids that are no screen are skipped. */
export function critScreensOf(doc: WorkspaceDoc, ids: readonly string[]): Screen[] {
  const want = new Set(ids);
  return doc.screens.filter((s) => want.has(s.id));
}

/** The ⌘K title: "Make a crit deck from 3 screens". */
export function critCommandTitle(n: number): string {
  return `Make a crit deck from ${n} screen${n === 1 ? "" : "s"}`;
}

/**
 * Where a comment pasted back on a screen's slide is pinned. A designer note needs an element (`file:line[:col]`, the
 * notes API), but a crit comment is about the whole screen, so it goes on an element of that screen's page: the first
 * one (outermost) that is not on every other screen's page, i.e. the page's own content rather than the shared layout;
 * the first one when every element is shared or no other screen has reported. Null when the screen's live frame has not
 * reported its page yet (nothing to pin to).
 */
export function critNoteSrc(screenId: string, srcs: Readonly<Record<string, readonly string[] | undefined>>): string | null {
  const own = srcs[screenId]?.filter(Boolean) ?? [];
  if (!own.length) return null;
  const others = Object.entries(srcs)
    .filter(([id, list]) => id !== screenId && list && list.length)
    .map(([, list]) => new Set(list));
  if (!others.length) return own[0]!;
  return own.find((src) => others.some((o) => !o.has(src))) ?? own[0]!;
}

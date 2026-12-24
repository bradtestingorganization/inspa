/**
 * A frame's states (FR-3; master doc › E04 Frames, anatomy callout 2 and the "Every part, specified" row), pure so they
 * test without a DOM: the order the state menu lists them in (from fixtures, then pinned), the chip's words ("Overdue ·
 * 2 of 3": the state showing, then its place among them), the ← → cycle, and the Simple words ("Looks like": Normal, Empty,
 * Loading, Problem; SY-3).
 *
 * The live app (no forced state) is the state with id "" and is called Normal; `FrameFacts.current` is null for it.
 */
import type { FrameFacts, FrameStateFact } from "./facts.js";

/** The id of the live app's own data: no state forced. */
export const LIVE_STATE = "";

/** The states in menu order: the fixtures first (in the host's order), then the pinned ones. */
export function orderedStates(states: readonly FrameStateFact[]): FrameStateFact[] {
  return [...states.filter((s) => s.kind === "fixture"), ...states.filter((s) => s.kind === "pinned")];
}

/** The id of the state showing: `current`, or the live app's. */
export const currentState = (facts: Pick<FrameFacts, "current">): string => facts.current ?? LIVE_STATE;

/** The Simple word for a state (SY-3): Normal, Empty, Loading or Problem; a pinned state keeps its own name. */
export function simpleLabel(s: Pick<FrameStateFact, "id" | "label" | "kind">): string {
  if (s.kind === "pinned") return s.label;
  if (s.id === LIVE_STATE) return "Normal";
  const id = s.id.toLowerCase();
  if (id.includes("load")) return "Loading";
  if (id.includes("empty") || id === "none") return "Empty";
  if (id.includes("error") || id.includes("fail") || id.includes("problem")) return "Problem";
  return s.label;
}

/** A state's words: its own label in Pro, the Simple word in Simple. */
export const stateLabelOf = (s: FrameStateFact, simple: boolean): string => (simple ? simpleLabel(s) : s.label);

/**
 * The looks a frame has, in order: a state the page has no look for (`missing`) is not one of them. Simple shows one row per word: two states that both read "Problem" (the app's
 * own error state and a held request error) are one row, the first.
 */
export function menuStates(states: readonly FrameStateFact[], simple: boolean): FrameStateFact[] {
  const all = orderedStates(states).filter((s) => !s.missing);
  if (!simple) return all;
  const seen = new Set<string>();
  return all.filter((s) => {
    const w = simpleLabel(s);
    if (seen.has(w)) return false;
    seen.add(w);
    return true;
  });
}

/**
 * What the chip reads (V3-02 › Header chips, AU-4 #1193): the state showing and where it sits among the states,
 * "Overdue · 2 of 3", never "Normal 5". `index` is 1-based in menu order. Null when the frame has no states.
 */
export function chipText(facts: Pick<FrameFacts, "states" | "current">, simple: boolean): { label: string; index: number; count: number } | null {
  const list = menuStates(facts.states, simple);
  if (!list.length) return null;
  const cur = currentState(facts);
  const shown = orderedStates(facts.states).find((s) => s.id === cur);
  const label = shown ? stateLabelOf(shown, simple) : "Normal";
  let i = list.findIndex((s) => s.id === cur);
  // Simple folds some states into one row ("Request error" under "Problem"): the position is that row's.
  if (i < 0 && shown) i = list.findIndex((s) => simpleLabel(s) === simpleLabel(shown));
  return { label, index: Math.max(i, 0) + 1, count: list.length };
}

/** The chip's words as one line: "Overdue · 2 of 3", or only the name when there is no other. */
export const chipLine = (t: { label: string; index: number; count: number }): string => (t.count > 1 ? `${t.label} · ${t.index} of ${t.count}` : t.label);

/** What a page shows in place of a state nobody designed, for its row. */
export const MISSING_WORDS: Record<NonNullable<FrameStateFact["missing"]>, string> = {
  normal: "looks like normal",
  blank: "goes blank",
  loading: "looks like loading",
  empty: "looks empty",
};

/**
 * The state ← (-1) or → (+1) moves to, wrapping round at either end; null when there is nothing to move to. Simple
 * cycles the rows Simple shows.
 */
export function cycleState(facts: Pick<FrameFacts, "states" | "current">, dir: 1 | -1, simple = false): string | null {
  const list = menuStates(facts.states, simple);
  if (list.length < 2) return null;
  const cur = currentState(facts);
  let i = list.findIndex((s) => s.id === cur);
  if (i < 0 && simple) {
    // The state showing is one Simple folds into another row ("Request error" under "Problem"): start from that row.
    const shown = orderedStates(facts.states).find((s) => s.id === cur);
    if (shown) i = list.findIndex((s) => simpleLabel(s) === simpleLabel(shown));
  }
  if (i < 0) return list[dir > 0 ? 0 : list.length - 1]!.id;
  return list[(i + dir + list.length) % list.length]!.id;
}

/** The fixture states for an app that declares `values` on its query parameter (#291), then the held request states (#307). */
export function fixtureStates(
  decl: { query: string; values: readonly string[] } | null,
  extra: readonly { id: string; label: string }[] = [],
): FrameStateFact[] {
  const declared = decl?.values ?? [];
  const label = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace(/[-_]/g, " ");
  const out: FrameStateFact[] = [{ id: LIVE_STATE, label: "Normal", kind: "fixture", count: 0 }];
  for (const v of declared) if (v) out.push({ id: v, label: label(v), kind: "fixture", count: 0 });
  if (!declared.includes("loading")) out.push({ id: "loading", label: "Loading", kind: "fixture", count: 0 });
  if (!declared.includes("request-error")) out.push({ id: "request-error", label: "Request error", kind: "fixture", count: 0 });
  // DA-7: the project's own fixture states (Signed out, and the ones Save as state made).
  for (const e of extra) if (!out.some((s) => s.id === e.id)) out.push({ id: e.id, label: e.label, kind: "fixture", count: 0 });
  return out;
}

/** The menu's right-hand hint for a state in Pro: where it comes from (live, the app's fixture, a held or failed request). */
export function stateHint(s: Pick<FrameStateFact, "id" | "kind">): string {
  if (s.kind === "pinned") return "pinned";
  if (s.id === LIVE_STATE) return "as it is now";
  if (s.id === "loading") return "still loading";
  if (s.id === "request-error") return "didn't load";
  if (s.id === "not-found") return "404";
  if (s.id === "no-access") return "403";
  return "sample data";
}

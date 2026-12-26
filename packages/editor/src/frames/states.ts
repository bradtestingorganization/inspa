/**
 * A page's states, pure so they test without a DOM: the order the open page's state menu lists them in (from fixtures,
 * then pinned), what they are called, which one shows, and the ← → cycle.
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

const NAMES: Readonly<Record<string, string>> = { [LIVE_STATE]: "Normal", "request-error": "Error", "sample-empty": "Empty" };

/** What a state is called: Normal, Empty, Loading, Error, or the app's (or the person's) own name for it. */
export const stateName = (s: Pick<FrameStateFact, "id" | "label" | "kind">): string => (s.kind === "pinned" ? s.label : (NAMES[s.id] ?? s.label));

/**
 * The looks a page has, in order: a state it has no look for (`missing`) is not one of them, and two states of one name
 * (the app's own Error and a request that failed) are one, the first.
 */
export function menuStates(states: readonly FrameStateFact[]): FrameStateFact[] {
  const seen = new Set<string>();
  return orderedStates(states).filter((s) => {
    if (s.missing) return false;
    if (s.kind === "pinned") return true;
    const name = stateName(s).toLowerCase();
    return !seen.has(name) && !!seen.add(name);
  });
}

/** Which of `menuStates` a page is showing: itself, or the one of its name that stands for it. */
export function shownState(facts: Pick<FrameFacts, "states" | "current">): FrameStateFact | undefined {
  const list = menuStates(facts.states);
  const id = currentState(facts);
  const at = facts.states.find((s) => s.id === id);
  return list.find((s) => s.id === id) ?? (at && list.find((s) => s.kind === at.kind && stateName(s) === stateName(at)));
}

/** The state ← (-1) or → (+1) moves to, wrapping round at either end; null when there is nothing to move to. */
export function cycleState(facts: Pick<FrameFacts, "states" | "current">, dir: 1 | -1): string | null {
  const list = menuStates(facts.states);
  if (list.length < 2) return null;
  const now = shownState(facts);
  if (!now) return list[dir > 0 ? 0 : list.length - 1]!.id;
  return list[(list.indexOf(now) + dir + list.length) % list.length]!.id;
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

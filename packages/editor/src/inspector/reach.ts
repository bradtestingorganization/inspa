/**
 * "Only here, or everywhere?": asked before a hand edit or a message changes a part other places use too. The answer
 * holds for that part while the same thing stays picked. The question for a hand edit shows in the right panel
 * (Inspector.tsx), for a message under it in the chat (runs/cards.tsx).
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { plainName } from "./context.js";

export type Reach = "here" | "all";

/** A part of the app: how many places in the code use it and the routes that show it. */
export interface PartUse {
  name: string;
  file: string;
  places: number;
  pages: readonly string[];
}

interface ReachState {
  /** What is picked, as {@link pickKey} names it. */
  pick: string;
  answers: Readonly<Record<string, Reach>>;
  /** The last answer, for a message about what is picked. */
  said: Reach | null;
  asking: { part: PartUse; answer: (r: Reach | null) => void } | null;
}

export const reach = createStore<ReachState>(() => ({ pick: "", answers: {}, said: null, asking: null }));
export const useReach = <T>(pick: (s: ReachState) => T): T => useStore(reach, pick);

/** Another pick forgets the answers, and the question that waited is taken back. */
export function setPick(pick: string): void {
  const s = reach.getState();
  if (s.pick === pick) return;
  reach.setState({ pick, answers: {}, said: null, asking: null });
  s.asking?.answer(null);
}

/** Used in one place and on one page: nothing to ask. */
export const isShared = (p: PartUse): boolean => p.places > 1 || p.pages.length > 1;

export function answer(part: string, r: Reach): void {
  const { asking } = reach.getState();
  reach.setState((s) => ({ answers: { ...s.answers, [part]: r }, said: r, asking: asking?.part.name === part ? null : asking }));
  if (asking?.part.name === part) asking.answer(r);
}

/** Asks about `part` unless it was answered. Null: they picked something else instead, so nothing is to be changed. */
export function ask(part: PartUse): Promise<Reach | null> {
  const s = reach.getState();
  const said = s.answers[part.name];
  if (said) return Promise.resolve(said);
  s.asking?.answer(null);
  return new Promise((resolve) => reach.setState({ asking: { part, answer: resolve } }));
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "Page header": a component's name in plain words. */
export const partName = (name: string): string => plainName(name, true);

/** "Button is used in 45 places, on 11 pages." */
export function reachWords(p: PartUse): string {
  const pages = p.pages.length;
  if (p.places > 1) return `${partName(p.name)} is used in ${p.places} places${pages ? `, on ${count(pages, "page")}` : ""}.`;
  return `${partName(p.name)} is on ${count(pages, "page")}.`;
}

/** What "everywhere" comes to, on the control: "All 9 uses", "All 4 pages". */
export const everywhereWords = (p: PartUse): string => (p.places > 1 ? `All ${p.places} uses` : `All ${p.pages.length} pages`);

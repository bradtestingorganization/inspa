/**
 * History and changes (master doc › Canvas screens › C11, E12 SF-10): the session's steps laid out as the
 * conversation. Pure reads only: which entries there are, who made them, the filters and search, the day groups and
 * the header's one-line summary.
 *
 * Until the engine's turns land (#879) a turn is one step: a prompt step is a turn (your prompt, the agent's reply,
 * its one change), a pick is its own entry, and every other step is a direct edit. When #879 sends turns, `entriesOf`
 * groups a turn's steps into one entry and nothing that draws them changes.
 */
import type { Step } from "../session.js";

export type EntryKind = "prompt" | "pick" | "edit" | "revert";

export interface HistoryEntry {
  /** Stable for the entry: its newest step's number. */
  id: number;
  kind: EntryKind;
  /** Its changes, oldest first. */
  steps: readonly Step[];
  /** Who made it ("You", a person's name). */
  who: string;
  mine: boolean;
  /** The agent that answered a prompt, in plain ink. */
  agent?: string;
  /** Your words, for a prompt. */
  prompt?: string;
  /** The element it was made on, for the target chip. */
  target?: string;
  /** One line: the agent's summary, or what the edit did. */
  line: string;
  cost?: number;
  at?: number;
  /** Every change in it is after the step the files are at (undone). */
  undone: boolean;
}

/** The step kinds an agent made (everything else a person made by hand, or a pick). */
const AGENT_KINDS = new Set(["prompt", "variant", "follow-up", "fix"]);

export function entryKind(s: Step): EntryKind {
  if (s.kind === "pick") return "pick";
  if (s.kind === "revert") return "revert";
  if (s.direct) return "edit";
  if (s.kind ? AGENT_KINDS.has(s.kind) : Boolean(s.prompt)) return "prompt";
  return "edit";
}

/** "you" or your name: the steps you made. A step with no author was made in this window (solo). */
function isMine(s: Step, you: string | null): boolean {
  if (!s.author) return true;
  const a = s.author.toLowerCase();
  return a === "you" || (you !== null && a === you.toLowerCase());
}

/** The session's steps as History's entries, newest first. */
export function entriesOf(steps: readonly Step[], cur: number, you: string | null = null): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const s of steps) {
    const kind = entryKind(s);
    const mine = isMine(s, you);
    out.push({
      id: s.n,
      kind,
      steps: [s],
      who: mine ? "You" : s.author!,
      mine,
      ...(kind === "prompt" ? { agent: s.agent ?? "Agent" } : {}),
      ...(s.prompt ? { prompt: s.prompt } : {}),
      ...(s.component ? { target: s.component } : {}),
      line: s.summary ?? s.label,
      ...(s.cost !== undefined ? { cost: s.cost } : {}),
      ...(s.at !== undefined ? { at: s.at } : {}),
      undone: s.n > cur,
    });
  }
  return out.reverse();
}

/** The header's filters (C11): everything, yours, the agents' runs, the direct edits. */
export type HistoryFilter = "all" | "mine" | "agents" | "direct";

export const FILTERS: ReadonlyArray<{ id: HistoryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "mine", label: "Mine" },
  { id: "agents", label: "Agents" },
  { id: "direct", label: "Direct edits" },
];

/** The entries a filter and a search keep: search finds a prompt, a summary, an element or a change. */
export function filterEntries(entries: readonly HistoryEntry[], filter: HistoryFilter, query = ""): HistoryEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (filter === "mine" && !e.mine) return false;
    if (filter === "agents" && e.kind !== "prompt") return false;
    if (filter === "direct" && e.kind !== "edit") return false;
    if (!q) return true;
    const words = [e.prompt, e.line, e.target, e.who, e.agent, ...e.steps.flatMap((s) => [s.label, s.component])];
    return words.some((w) => w && w.toLowerCase().includes(q));
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today", "Yesterday", or the date ("28 Nov"). */
export function dayLabel(at: number | undefined, now: number = Date.now()): string {
  if (at === undefined) return "Earlier";
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The entries grouped by day, in the order given (newest first). */
export function groupByDay(entries: readonly HistoryEntry[], now: number = Date.now()): Array<{ day: string; entries: HistoryEntry[] }> {
  const out: Array<{ day: string; entries: HistoryEntry[] }> = [];
  for (const e of entries) {
    const day = dayLabel(e.at, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.entries.push(e);
    else out.push({ day, entries: [e] });
  }
  return out;
}

/** "14:02": a step's time. */
export function timeOf(at: number | undefined): string {
  if (at === undefined) return "";
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The header's one line: "13 steps since yesterday · 9 changes not sent to dev". */
export function historySummary(steps: readonly Step[], ready: number, now: number = Date.now()): string {
  if (!steps.length) return "No steps yet";
  const first = steps[0]!.at;
  const since = first === undefined ? "" : ` since ${dayLabel(first, now).toLowerCase()}`;
  const count = steps.length === 1 ? "1 step" : `${steps.length} steps`;
  const send = ready === 1 ? "1 change not sent to dev" : `${ready} changes not sent to dev`;
  return `${count}${since} · ${send}`;
}

/** The entry that holds step `n`, or the newest when `n` is null or not found. */
export function entryAt(entries: readonly HistoryEntry[], n: number | null): HistoryEntry | null {
  if (n !== null) {
    const hit = entries.find((e) => e.steps.some((s) => s.n === n));
    if (hit) return hit;
  }
  return entries[0] ?? null;
}

/** The verb on the entry's first line: "asked", "edited", "picked", "reverted". */
export function entryVerb(kind: EntryKind): string {
  return kind === "prompt" ? "asked" : kind === "pick" ? "picked" : kind === "revert" ? "reverted" : "edited";
}

/** "$0.05", or null when the agent reported none. */
export function costLabel(cost: number | undefined): string | null {
  if (cost === undefined) return null;
  return `$${cost < 0.01 && cost > 0 ? cost.toFixed(3) : cost.toFixed(2)}`;
}

/** A file path for the change's File line, its column dropped ("src/App.tsx:12"). */
export function fileLine(src: string | undefined): string | null {
  if (!src) return null;
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(src);
  return m ? `${m[1]}:${m[2]}` : src;
}

/**
 * Where "You are here" goes (C11): right under the newest entry the files are at; undone entries sit above it. The
 * entries' length when every one is undone (the line then goes under the last, the session's start).
 */
export function hereIndex(entries: readonly HistoryEntry[]): number {
  const i = entries.findIndex((e) => !e.undone);
  return i < 0 ? entries.length : i;
}

/** The frame fields a follow-up's target needs. */
export interface TargetFrame {
  id: string;
  name: string;
  route?: string | null;
  draft?: boolean;
}

/** Where a follow-up from History goes: the composer's target shape (CM-4), without importing the composer. */
export interface FollowUpTarget {
  frameId: string | null;
  name: string;
  element?: { src: string; name: string; isComponent: boolean; box: { x: number; y: number; width: number; height: number } };
}

/**
 * A follow-up continues a turn (C11): the same screen and the same element. The screen is the one the turn was made on
 * (its route), else the selected frame, else the first frame in the app. The element is where the turn's change is
 * written, when it was made on one; without one the follow-up is about the whole screen.
 */
export function followUpTarget(e: HistoryEntry, frames: readonly TargetFrame[], selected: string | null = null): FollowUpTarget {
  const step = e.steps.find((s) => s.src) ?? e.steps[0];
  const inApp = (f: TargetFrame) => !f.draft && !!f.route;
  const frame =
    (step?.route ? frames.find((f) => f.route === step.route && inApp(f)) : undefined) ?? frames.find((f) => f.id === selected) ?? frames.find(inApp) ?? null;
  const name = step?.component ?? e.target ?? frame?.name ?? "";
  const src = step?.src;
  return {
    frameId: frame?.id ?? null,
    name,
    ...(src ? { element: { src, name, isComponent: !!step?.component, box: { x: 0, y: 0, width: 0, height: 0 } } } : {}),
  };
}

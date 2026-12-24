/**
 * History and changes (master doc › Canvas screens › C11, E12 SF-10): the session's steps laid out as the
 * conversation. Pure reads only: which entries there are, who made them, the filters and search, the day groups and
 * the header's one-line summary.
 *
 * A turn is one agent run (#879): the steps that share a `runId` (your prompt, the agent's reply, its changes). A pick
 * is its own entry, and every other step is a direct edit. A prompt step with no run (saved before #879) is a turn alone.
 */
import { MODEL_SERVICE_NAMES, saidWords, stepsTaken } from "@inspa/protocol";
import type { Step } from "../session.js";
import { words } from "../system/model.js";
import { propWords } from "./styleWords.js";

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
  at?: number;
  /** Every change in it was undone. */
  undone: boolean;
}

/**
 * One step's pictures (History › before and after, C11; editor 1's ChangeShots, #1369). `before` and `after` are the
 * whole screen (the Viewing cover shows those); `element` is the close-up pair, there only when both sides have one.
 */
export interface StepShotsView {
  before?: string;
  after?: string;
  /** `after` is missing only while it is being taken (`pending`). */
  element?: { before: string; after?: string };
  /** What both sides were shot in: the frame's size, the forced theme, the route. */
  conditions?: { width: number; height: number; theme?: string; route?: string };
  /** The after picture is still being taken: ask again shortly. */
  pending?: boolean;
  /** Why there is no picture (and the fix when there is no screenshot browser). */
  why?: string;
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

/**
 * The session's steps as History's entries, newest first. A run's steps (the same `runId`, #879) are one prompt turn,
 * as core's `historyEntries` groups them: the prompt of its first step, the agent's last summary, the costs summed, the
 * check of its last checked step, undone only when every step is. A step with no run (a direct edit, a pick, a revert,
 * a prompt saved before #879) is an entry alone.
 */
export function entriesOf(steps: readonly Step[], cur: number, you: string | null = null): HistoryEntry[] {
  const groups: Step[][] = [];
  const byRun = new Map<string, Step[]>();
  for (const s of steps) {
    if (s.back !== undefined) continue; // what Inspa adds by itself after an undo
    const turn = s.runId !== undefined && entryKind(s) === "prompt";
    const run = turn ? byRun.get(s.runId!) : undefined;
    if (run) {
      run.push(s);
      continue;
    }
    const g = [s];
    groups.push(g);
    if (turn) byRun.set(s.runId!, g);
  }
  // Oldest first, so a revert reads the entries it took back (an Undo restore reads the restore's own line).
  const out: HistoryEntry[] = [];
  const live = new Set(stepsTaken(steps, cur));
  for (const g of groups) {
    const e = entryOf(g, live, you);
    if (e.kind === "revert") {
      const ns = e.steps.flatMap(revertedSteps);
      // Its change row reads the same words: a revert entry is one step, and its label is the daemon's numbers.
      if (ns.length) {
        e.line = revertLine(ns, out);
        e.steps = e.steps.map((s) => ({ ...s, label: e.line }));
      }
    }
    out.push(e);
  }
  return out.reverse();
}

/**
 * The step numbers a revert step took back: #879's `reverts` once the editor's Step carries it, else read from the
 * daemon's summary ("Undid change 2: …", "Undid changes 2, 3"). Empty when neither says.
 */
export function revertedSteps(s: Step): number[] {
  const r = (s as Step & { reverts?: unknown }).reverts;
  if (Array.isArray(r) && r.length && r.every((n) => Number.isInteger(n))) return r as number[];
  const m = /^Undid changes? (\d+(?:,\s*\d+)*)/.exec(s.label);
  return m ? m[1]!.split(/,\s*/).map(Number) : [];
}

/**
 * A turn as a revert line (and its toast) quotes it: the first line of its prompt, cut at 60 characters, so a
 * multi-line prompt ("Turn two\n- font-weight: 700") reads by its title. The words stay the person's own.
 */
export function quoteTitle(text: string): string {
  const first = text.split("\n")[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}
/** What a style's name or a tag says: `--color-accent` is "accent", `<StatusPill>` "status pill". */
const nameWords = (n: string) => words(n.replace(/^--/, "").replace(/^color-(?=.)/, "")).toLowerCase();
const isColor = (name: string, value: string) => /^--color-/.test(name) || /^(#|rgb|hsl|oklch|oklab|lab|lch|color)/.test(value);

/**
 * A change made by hand, as History says it: never a file, a tag or a style's name in the code. The daemon's own line
 * stays on the step, for the pull request.
 */
export function plainLine(line: string): string {
  const own = /^(.+?) · (.+?) · .* → .*$/s.exec(line);
  if (own) return `${own[1]} ${own[2]!.toLowerCase()}`;
  const color = /^Design system: (new token )?(--[\w-]+):?(?: \(([\w -]+)\))? (.+)$/.exec(line);
  if (color) {
    const value = color[4]!.split(" → ").pop()!;
    const what = `the ${nameWords(color[2]!)}${isColor(color[2]!, value) ? " color" : ""}`;
    if (color[1]) return `Added ${what}`;
    return `Changed ${what}${color[3] && color[3] !== "base" && color[3] !== "all modes" ? ` in ${color[3]}` : ""}`;
  }
  const css = /^\S+ ([a-z-]+): .+ \([^()]+\)$/.exec(line);
  if (css) return propWords(css[1]!);
  return line
    .replace(/^Design system: (.)/, (_, c: string) => c.toUpperCase())
    .replace(/ \([^()]*\.\w+:\d+(:\d+)?\)/g, "")
    .replace(/<([\w.]+)>/g, (_, tag: string) => nameWords(tag))
    .replace(/(^|\s)(--[\w-]+)/g, (_, gap: string, n: string) => gap + nameWords(n))
    .replace(/^./, (c) => c.toUpperCase());
}
const titleOf = (e: HistoryEntry): string => quoteTitle(e.prompt ?? e.line);
const changes = (n: number): string => (n === 1 ? "1 change" : `${n} changes`);

/**
 * A revert card's line in the designer's words (V3-10 Kinds, state 5), never the daemon's step numbers. `earlier` is
 * the entries before it, oldest first. One turn taken back: `Undid "<its prompt>"` (or `Undid a change in "…"` when
 * only some of its changes were). Several: a restore, `Restored to "<the turn before them>" · Undid 2 turns · 3 changes`.
 */
export function revertLine(reverted: readonly number[], earlier: readonly HistoryEntry[]): string {
  const ns = new Set(reverted);
  const hit = earlier.filter((e) => e.steps.some((s) => ns.has(s.n)));
  if (hit.length === 1) {
    const e = hit[0]!;
    // Taking back a revert: an Undo restore, or the toast's Undo after Undo this change.
    if (e.kind === "revert") {
      const restore = /^Restored to (".*?") · /.exec(e.line);
      if (restore) return `Undid the restore to ${restore[1]}`;
      const undo = /^Undid (?:a change in )?(".*")$/.exec(e.line);
      if (undo) return `Brought back ${undo[1]}`;
    }
    return e.steps.every((s) => ns.has(s.n)) ? `Undid "${titleOf(e)}"` : `Undid a change in "${titleOf(e)}"`;
  }
  if (hit.length > 1) {
    const counts = `Undid ${hit.length} turns · ${changes(ns.size)}`;
    const before = earlier[earlier.indexOf(hit[0]!) - 1];
    return before ? `Restored to "${titleOf(before)}" · ${counts}` : counts;
  }
  return ns.size > 1 ? `Undid ${changes(ns.size)}` : "Undid a change";
}

function entryOf(g: readonly Step[], live: ReadonlySet<number>, you: string | null): HistoryEntry {
  const first = g[0]!;
  const last = g[g.length - 1]!;
  const kind = entryKind(first);
  const mine = isMine(first, you);
  const prompt = g.find((s) => s.prompt)?.prompt;
  const target = g.find((s) => s.component)?.component;
  const summary = [...g].reverse().find((s) => s.summary)?.summary;
  return {
    id: last.n,
    kind,
    steps: g,
    who: mine ? "You" : first.author!,
    mine,
    ...(kind === "prompt" ? { agent: agentName(first.agent) } : {}),
    ...(prompt && kind !== "edit" ? { prompt: saidWords(prompt) } : {}),
    ...(target ? { target } : {}),
    line: kind === "edit" ? plainLine(prompt ?? summary ?? last.label) : (summary ?? last.label),
    ...(first.at !== undefined ? { at: first.at } : {}),
    undone: g.every((s) => !live.has(s.n)),
  };
}

/**
 * The agent's product name for a turn (V3-10 Turn card: "Claude Code · 1 change", AU-11): an adapter id ("claude",
 * "openai", "cursor", "fake") or a composer id ("codex") becomes its display name, as the hand-off credit line names
 * them; a name that already reads as one passes through. "default" is a model, never an agent, so it names nobody.
 */
const AGENT_NAMES: Record<string, string> = {
  claude: "Claude Code",
  "claude-code": "Claude Code",
  openai: "Codex",
  codex: "Codex",
  cursor: "Cursor",
  fake: "Fake agent",
  ...MODEL_SERVICE_NAMES,
};
export function agentName(id: string | undefined | null): string {
  const raw = (id ?? "").trim();
  if (!raw || raw.toLowerCase() === "default") return "Agent";
  return AGENT_NAMES[raw.toLowerCase()] ?? raw;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * When a turn happened, as a designer says it (V3-10 Turn card: "2 min ago", absolute on hover): seconds to weeks,
 * then the date. A time a little ahead of `now` (clock skew) is "just now".
 */
export function relativeTime(at: number | undefined, now: number = Date.now()): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  const d = Math.max(0, now - at);
  if (d < 10_000) return "just now";
  if (d < MIN) return `${Math.floor(d / 1000)} sec ago`;
  if (d < HOUR) return `${Math.floor(d / MIN)} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`;
  if (d < 2 * DAY) return "yesterday";
  if (d < WEEK) return `${Math.floor(d / DAY)} days ago`;
  if (d < 5 * WEEK) {
    const w = Math.floor(d / WEEK);
    return w === 1 ? "1 week ago" : `${w} weeks ago`;
  }
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** The same at the end of a row: "8 min", "Yesterday", "Just now". */
export function shortTime(at: number | undefined, now?: number): string {
  const t = relativeTime(at, now).replace(/ ago$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * The frames an entry changed (C11: hovering it outlines them): the app's frames on the screens its steps were made on.
 * A step with no screen (a draft, a direct edit saved without one) outlines nothing.
 */
export function framesChanged(e: HistoryEntry, frames: readonly TargetFrame[]): string[] {
  const routes = new Set(e.steps.map((s) => s.route).filter((r): r is string => !!r));
  return frames.filter((f) => !f.draft && !!f.route && routes.has(f.route)).map((f) => f.id);
}

/**
 * How one frame shows while History views the app as it was after step `n` (E12 SF-10 › click a step's time, SF-6
 * "Viewing 13:30"). Rebuilt from the steps' pictures, not from an engine checkout of the files:
 * - `live`: no later step changed its screen, so the running frame already is how it was (read-only while viewing);
 * - `shot`: the picture of it then: the after picture of the last step at or before `n` on its screen, else the before
 *   picture of the first step after `n` (a screen first changed later looked like that until then);
 * - `none`: a draft or a frame with no screen, which steps don't record: it says so instead of showing the app now;
 * - `missing`: a later step may have changed it (one that recorded no screen counts as any screen) and no step on its
 *   screen has a picture of it then: it says there is no picture, never the app as it is now.
 */
export type ViewedFrame = { kind: "live" } | { kind: "shot"; n: number; side: "before" | "after" } | { kind: "none" } | { kind: "missing" };

export function frameAtStep(steps: readonly Step[], n: number, frame: TargetFrame): ViewedFrame {
  if (frame.draft || !frame.route) return { kind: "none" };
  if (!steps.some((s) => s.n > n && (!s.route || s.route === frame.route))) return { kind: "live" };
  const on = steps.filter((s) => s.route === frame.route);
  const upTo = on.filter((s) => s.n <= n);
  const last = upTo[upTo.length - 1];
  if (last) return { kind: "shot", n: last.n, side: "after" };
  const next = on.find((s) => s.n > n);
  return next ? { kind: "shot", n: next.n, side: "before" } : { kind: "missing" };
}

/** The frame fields a follow-up's target needs. */
export interface TargetFrame {
  id: string;
  name: string;
  route?: string | null;
  draft?: boolean;
}

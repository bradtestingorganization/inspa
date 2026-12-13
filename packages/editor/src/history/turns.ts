/**
 * History and changes (master doc › Canvas screens › C11, E12 SF-10): the session's steps laid out as the
 * conversation. Pure reads only: which entries there are, who made them, the filters and search, the day groups and
 * the header's one-line summary.
 *
 * A turn is one agent run (#879): the steps that share a `runId` (your prompt, the agent's reply, its changes). A pick
 * is its own entry, and every other step is a direct edit. A prompt step with no run (saved before #879) is a turn alone.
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
  /** The check pass its last checked step landed with (#444). */
  check?: "passed" | "needs-look";
  /** Every change in it is after the step the files are at (undone). */
  undone: boolean;
  /** Behaviour changes in it the designer skipped (#879): not made, so no step; Run it now starts them again. */
  skipped?: readonly SkippedRun[];
  /** A run currently running or waiting, shown at the top of the timeline (V3-10 T-HI-01, MO-HI-10). */
  pending?: boolean;
  /** Run id of a pending turn. */
  runId?: string;
  /** A run that ended with no change (#1732: a ×3 run whose options were all kept): its settled words, for the meta line. */
  settled?: string;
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

/** The pair a change compares: the element close-up when both sides have one, else the screen. */
export function shotPair(s: StepShotsView | null | undefined): { before?: string; after?: string; of: "element" | "screen" } {
  if (s?.element) return { ...s.element, of: "element" };
  return { ...(s?.before ? { before: s.before } : {}), ...(s?.after ? { after: s.after } : {}), of: "screen" };
}

/**
 * `1280 × 800 · dark theme · Invoices`: what both sides were shot in. The screen goes by its frame's name; a raw route
 * shows in repo files only (a draft's route is a file name in disguise: Decisions › Files, not modes).
 */
export function shotInText(c: StepShotsView["conditions"], frameName: string | undefined, repo: boolean): string {
  if (!c) return "";
  const where = frameName ?? (repo ? c.route : undefined);
  return [`${c.width} × ${c.height}`, c.theme ? `${c.theme} theme` : "the app's own theme", ...(where ? [where] : [])].join(" · ");
}

/**
 * A behaviour change the designer skipped (engine #879, `GET /api/session/history`): a held run said no to. It made no
 * step, so the session's steps don't show it; History lists it as "not made", with Run it now.
 */
export interface SkippedRun {
  /** The change's id (`k<run id>`). */
  id: string;
  /** Its turn's id (`r<run id>`). */
  entry: string;
  /** When its run started (ms). */
  at: number;
  title: string;
  person?: string;
  agent?: string;
  component?: string;
  /** Repo files only (the engine leaves them out on a draft). */
  files: readonly string[];
  /** Run it now: a new run with the same prompt and target. */
  rerun: { prompt: string; src?: string; component?: string; route?: string };
}

/**
 * The entries with the skipped behaviour changes added (C11: "1 skipped" on the turn, "not made" in its changes). A
 * skipped run whose run also landed steps joins that turn; one that landed nothing is a prompt turn of its own, placed
 * by its time. Its id is negative (minus its time), so it never meets a step number and stays put across reloads.
 */
export function withSkipped(entries: readonly HistoryEntry[], skipped: readonly SkippedRun[], you: string | null = null): HistoryEntry[] {
  const out = entries.map((e) => ({ ...e }));
  for (const k of skipped) {
    const runId = k.entry.startsWith("r") ? k.entry.slice(1) : k.entry;
    const turn = out.find((e) => e.kind === "prompt" && e.steps.some((s) => s.runId === runId));
    if (turn) {
      turn.skipped = [...(turn.skipped ?? []), k];
      continue;
    }
    const mine = !k.person || k.person.toLowerCase() === "you" || (you !== null && k.person.toLowerCase() === you.toLowerCase());
    const own: HistoryEntry = {
      id: -k.at,
      kind: "prompt",
      steps: [],
      who: mine ? "You" : k.person!,
      mine,
      agent: agentName(k.agent),
      prompt: k.rerun.prompt,
      ...(k.component || k.rerun.component ? { target: (k.component ?? k.rerun.component)! } : {}),
      line: k.title,
      at: k.at,
      undone: false,
      skipped: [k],
    };
    // Newest first: before the first entry that started earlier.
    const i = out.findIndex((e) => e.at !== undefined && e.at < k.at);
    out.splice(i < 0 ? out.length : i, 0, own);
  }
  return out;
}

/** "1 skipped", "2 skipped", or nothing. */
export function skippedLabel(e: HistoryEntry): string {
  const n = e.skipped?.length ?? 0;
  return n ? `${n} skipped` : "";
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
  for (const g of groups) {
    const e = entryOf(g, cur, you);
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

function entryOf(g: readonly Step[], cur: number, you: string | null): HistoryEntry {
  const first = g[0]!;
  const last = g[g.length - 1]!;
  const kind = entryKind(first);
  const mine = isMine(first, you);
  const prompt = g.find((s) => s.prompt)?.prompt;
  const target = g.find((s) => s.component)?.component;
  const summary = [...g].reverse().find((s) => s.summary)?.summary;
  const costs = g.filter((s) => s.cost !== undefined).map((s) => s.cost!);
  const landed = [...g].reverse().find((s) => s.check)?.check;
  const check = landed ? (landed.result.passed ? ("passed" as const) : ("needs-look" as const)) : undefined;
  return {
    id: last.n,
    kind,
    steps: g,
    who: mine ? "You" : first.author!,
    mine,
    ...(kind === "prompt" ? { agent: agentName(first.agent) } : {}),
    ...(prompt ? { prompt } : {}),
    ...(target ? { target } : {}),
    line: summary ?? last.label,
    ...(costs.length ? { cost: costs.reduce((a, b) => a + b, 0) } : {}),
    ...(check ? { check } : {}),
    ...(first.at !== undefined ? { at: first.at } : {}),
    undone: g.every((s) => s.n > cur),
  };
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
    const words = [
      e.prompt,
      e.line,
      e.target,
      e.who,
      e.agent,
      ...e.steps.flatMap((s) => [s.label, s.component]),
      ...(e.skipped ?? []).flatMap((k) => [k.title, k.component]),
    ];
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

/** The hover title for a relative time: "11 Dec 2026, 14:02". */
export function absoluteTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  return `${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}, ${timeOf(at)}`;
}

/** "History, 12 turns": the way in names its turns (V3-10 Anatomy › The way in). */
export function turnsLabel(n: number): string {
  return n <= 0 ? "no turns" : n === 1 ? "1 turn" : `${n} turns`;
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

/** One change opened's views (C11): Side by side, Slider, and Code (repo files only). */
export type ChangeView = "side" | "slider" | "code";

export const CHANGE_VIEWS: ReadonlyArray<{ id: ChangeView; label: string }> = [
  { id: "side", label: "Side by side" },
  { id: "slider", label: "Slider" },
  { id: "code", label: "Code" },
];

/** The views a change opens in: Code only for repo files; a draft reads in plain words (Decisions › Files, not modes). */
export function changeViews(repo: boolean): ReadonlyArray<{ id: ChangeView; label: string }> {
  return repo ? CHANGE_VIEWS : CHANGE_VIEWS.filter((v) => v.id !== "code");
}

/** The reply's check result (#444, RN-11): "Check passed", "Needs a look", or null when no check ran. */
export function checkLabel(check: HistoryEntry["check"]): string | null {
  return check === "passed" ? "Check passed" : check === "needs-look" ? "Needs a look" : null;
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
 * A change's File line (V3-10, #1300): where its element is written when the step changed that file, else the first file
 * it changed. An open run (nothing selected) is anchored on the app's entry (`src/main.tsx:9:3#<token>`) but changes
 * other files; naming the entry would point at a file the change never touched. A selection token (`#…`) never shows.
 */
export function stepFile(s: Pick<Step, "src" | "files">): string | null {
  const src = s.src?.replace(/#.*$/, "") || undefined;
  const files = s.files ?? [];
  const srcFile = src ? (/^(.*?)(?::\d+){1,2}$/.exec(src)?.[1] ?? src) : undefined;
  if (src && (!files.length || files.includes(srcFile!))) return fileLine(src);
  const first = files[0];
  if (!first) return null;
  return files.length > 1 ? `${first} +${files.length - 1}` : first;
}

/** A file path in a line of text, with its line and column and the word that leads into it ("at src/App.tsx:12:5"). */
const PATH_IN_TEXT =
  /(?:\s+(?:at|in|on|from)\s+)?(?:[\w@.-]+\/)*[\w@-]+(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|css|scss|html?|json|vue|svelte|mdx?)(?::\d+){0,2}\b/g;

/**
 * A line with its file paths taken out, for a draft (Decisions › Files, not modes): an agent's reply or a step's label
 * often names the file it wrote ("… on <p> at src/StateMessage.tsx:16"); a draft reads in plain words.
 */
export function withoutFiles(line: string): string {
  return line
    .replace(PATH_IN_TEXT, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:)])/g, "$1")
    .trim();
}

/**
 * Where "You are here" goes (C11): right under the newest entry the files are at; undone entries sit above it. The
 * entries' length when every one is undone (the line then goes under the last, the session's start).
 */
export function hereIndex(entries: readonly HistoryEntry[]): number {
  const i = entries.findIndex((e) => !e.undone);
  return i < 0 ? entries.length : i;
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
  const k = e.skipped?.[0]?.rerun;
  const step = e.steps.find((s) => s.src) ?? e.steps[0] ?? (k ? { src: k.src, route: k.route, component: k.component } : undefined);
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

export interface PendingRunInput {
  id: string;
  prompt: string;
  state: string;
  by: string;
  byName?: string;
  agent?: string;
  at: number;
  /** A ×3 run's options; `kept` once Keep all settled it (#1732). */
  options?: { kept?: boolean; items: ReadonlyArray<{ failed?: string }> };
  endedAt?: number;
}

/**
 * Prepends active (`running`, `waiting`, `landing`) runs as pending turns at the top of the timeline (T-HI-01, MO-HI-10).
 */
export function withPendingRun(entries: readonly HistoryEntry[], runs: readonly PendingRunInput[], you: string | null = "you"): HistoryEntry[] {
  const active = runs.filter((r) => (r.state === "running" || r.state === "waiting" || r.state === "landing") && !r.options?.kept);
  const settled = withKeptRuns(entries, runs, you);
  if (!active.length) return settled;
  const pending: HistoryEntry[] = active
    .slice()
    .sort((a, b) => b.at - a.at)
    .map((r, i) => {
      const mine = !r.by || r.by === you || r.by.toLowerCase() === "you";
      return {
        id: -(1_000_000_000 + r.at + i),
        kind: "prompt",
        steps: [],
        who: mine ? "You" : (r.byName ?? r.by),
        mine,
        agent: agentName(r.agent ?? "claude"),
        prompt: r.prompt,
        line: "Working…",
        at: r.at,
        undone: false,
        pending: true,
        runId: r.id,
      };
    });
  return [...pending, ...settled];
}

/**
 * V3-10 / V3-08 (#1732): a ×3 run settled by Keep all made no change, so it has no step; its turn reads settled ("Kept
 * 3 as explore drafts"), in time order among the turns, for as long as this window knows the run.
 */
function withKeptRuns(entries: readonly HistoryEntry[], runs: readonly PendingRunInput[], you: string | null): HistoryEntry[] {
  const kept = runs.filter((r) => r.options?.kept);
  if (!kept.length) return [...entries];
  const out = [...entries];
  for (const [i, r] of kept.entries()) {
    const mine = !r.by || r.by === you || r.by.toLowerCase() === "you";
    const n = r.options!.items.filter((o) => !o.failed).length;
    const at = r.endedAt ?? r.at;
    const e: HistoryEntry = {
      id: -(2_000_000_000 + r.at + i),
      kind: "prompt",
      steps: [],
      who: mine ? "You" : (r.byName ?? r.by),
      mine,
      agent: r.agent ?? "Claude",
      prompt: r.prompt,
      line: `Kept ${n} as explore drafts`,
      at,
      undone: false,
      runId: r.id,
      settled: "kept as explore drafts",
    };
    const k = out.findIndex((x) => (x.at ?? 0) < at);
    out.splice(k < 0 ? out.length : k, 0, e);
  }
  return out;
}

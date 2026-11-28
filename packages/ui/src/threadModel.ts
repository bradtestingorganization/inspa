/**
 * The prompt thread (#256): the Prompt tab shows the session's prompts as a conversation,
 * each with its streamed progress and its result. The server keeps the thread for the run
 * (`GET /api/session/thread`, see the CLI's thread.ts), so it survives a UI reload; this
 * reducer merges that list with the edit running in this tab, whose events arrive first.
 */
import { formatSeconds, parseEditTiming, timingTotalMs, type EditTiming } from "@inspa/core/timing";
import type { EditStreamEvent, FileDiff, Finding } from "./api.js";
import { applyGroupEvent, isPartial, type EditGroup } from "./editGroups.js";
import { parseImages, type PromptImage } from "./images.js";

/** What an entry's edit ran on: the edit API's selection fields (so Retry reruns it exactly). */
export interface ThreadSelection {
  src: string;
  component?: string;
  usage?: string;
  scope?: "instance" | "component";
  definition?: string;
  uses?: number;
  props?: Record<string, unknown>;
  /**
   * Multi-select (#257): the other selected elements, so Retry reruns the edit on all of them.
   * Their components (#1368): one with `scope: "component"` is a component edited at its definition.
   */
  also?: Array<{
    src: string;
    component?: string;
    usage?: string;
    props?: Record<string, unknown>;
    scope?: "instance" | "component";
    definition?: string;
    uses?: number;
  }>;
}

export type ThreadStatus = "running" | "done" | "error" | "stopped";

export interface ThreadEntry {
  /** The server's entry id (`t1`, …), or `local-N` until the stream names it. */
  id: string;
  prompt: string;
  selection: ThreadSelection;
  status: ThreadStatus;
  progress: string[];
  summary?: string;
  /** One plain-language line (#334), shown before the summary. */
  headline?: string;
  error?: string;
  reason?: string;
  files: string[];
  findings?: Finding[];
  /** Only for an edit this tab ran (the server doesn't keep diffs). */
  diffs?: FileDiff[];
  durationMs?: number;
  /** How the edit ran and where its time went (#1494), when the list carries it; otherwise the entry's step has it. */
  timing?: EditTiming;
  /** The session step the edit made, while it exists. */
  step?: number;
  /** That step is undone (after the current step). */
  undone?: boolean;
  replaces?: string;
  replacedBy?: string;
  startedAt?: string;
  /** Reference images (#269) sent with the prompt. */
  images?: PromptImage[];
  /**
   * Parallel multi-select (#1367): the change's agent calls, one per file, with what each is doing
   * (while running) or did. Only for an edit this tab ran.
   */
  groups?: EditGroup[];
  /**
   * A call failed and the others landed (#1367): `ask` until the designer chose to keep what
   * landed (`kept`). Discarding undoes the step. Only for an edit this tab ran.
   */
  partial?: "ask" | "kept";
}

export interface ThreadState {
  entries: ThreadEntry[];
  /**
   * Ids of the edits this tab started (local, then the server's once assigned). A server list
   * read before such an edit was registered (a slow `GET` answered after the stream named the
   * entry, e.g. under load, #499) must not drop it while it still runs.
   */
  mine?: string[];
}

export const EMPTY_THREAD: ThreadState = { entries: [] };

export type ThreadAction =
  /** The server's list (replaces what it knows; a local edit it doesn't list yet is kept). */
  | { type: "load"; entries: ThreadEntry[] }
  | { type: "start"; id: string; prompt: string; selection: ThreadSelection; replaces?: string; images?: PromptImage[] }
  /** The stream named the local entry's server id. */
  | { type: "assign"; id: string; serverId: string }
  | { type: "progress"; id: string; line: string }
  /** A stream event of a parallel multi-select (#1367): it updates the entry's calls, and its line (if any) is progress. */
  | { type: "group"; id: string; event: EditStreamEvent; line?: string }
  | {
      type: "done";
      id: string;
      summary?: string;
      headline?: string;
      files: string[];
      findings?: Finding[];
      diffs?: FileDiff[];
      durationMs?: number;
      /** What each call of a parallel multi-select did (#1367). */
      groups?: EditGroup[];
    }
  /** The designer kept what landed of a partly failed change (#1367). */
  | { type: "partial-kept"; id: string }
  | { type: "failed"; id: string; message: string; reason?: string };

const MAX_PROGRESS = 50;

function withMine(state: ThreadState, mine: string[] | undefined): ThreadState {
  return mine?.length ? { ...state, mine } : state;
}

function patch(state: ThreadState, id: string, f: (e: ThreadEntry) => ThreadEntry): ThreadState {
  let hit = false;
  const entries = state.entries.map((e) => {
    if (e.id !== id) return e;
    hit = true;
    return f(e);
  });
  return hit ? withMine({ entries }, state.mine) : state;
}

export function threadReducer(state: ThreadState, a: ThreadAction): ThreadState {
  switch (a.type) {
    case "load": {
      const known = new Set(a.entries.map((e) => e.id));
      const byId = new Map(state.entries.map((e) => [e.id, e]));
      const merged = a.entries.map((e) => {
        const mine = byId.get(e.id);
        // The server doesn't keep diffs; keep the ones this tab got. A running local entry
        // keeps its own (newer) progress until the server reports it finished.
        if (!mine) return e;
        // A stale answer (asked before this tab saw the edit finish) doesn't undo the finish.
        if (mine.status !== "running" && e.status === "running") return mine;
        const keep = mine.status === "running" && e.status === "running" ? { progress: mine.progress } : {};
        return {
          ...e,
          ...keep,
          ...(mine.diffs && !e.diffs ? { diffs: mine.diffs } : {}),
          // #1367: the server's list has no calls; keep the ones this tab saw, and its choice.
          ...(mine.groups && !e.groups ? { groups: mine.groups } : {}),
          ...(mine.partial && !e.partial ? { partial: mine.partial } : {}),
        };
      });
      const mine = new Set(state.mine ?? []);
      const local = state.entries.filter(
        (e) => !known.has(e.id) && (e.id.startsWith("local-") || mine.has(e.id)) && e.status === "running",
      );
      const entries = [...merged, ...local];
      // Only running edits need the mark; finished ones follow the server's list again.
      const running = new Set(entries.filter((e) => e.status === "running").map((e) => e.id));
      return withMine({ entries }, [...mine].filter((id) => running.has(id)));
    }
    case "start": {
      let entries = state.entries;
      if (a.replaces) entries = entries.map((e) => (e.id === a.replaces ? { ...e, replacedBy: a.id } : e));
      const entry: ThreadEntry = {
        id: a.id,
        prompt: a.prompt,
        selection: a.selection,
        status: "running",
        progress: [],
        files: [],
        ...(a.replaces ? { replaces: a.replaces } : {}),
        ...(a.images?.length ? { images: a.images } : {}),
      };
      return withMine({ entries: [...entries, entry] }, [...(state.mine ?? []), a.id]);
    }
    case "assign":
      return withMine(
        {
          entries: state.entries.map((e) =>
            e.id === a.id ? { ...e, id: a.serverId } : e.replacedBy === a.id ? { ...e, replacedBy: a.serverId } : e,
          ),
        },
        (state.mine ?? []).map((id) => (id === a.id ? a.serverId : id)),
      );
    case "progress":
      return patch(state, a.id, (e) => {
        if (e.progress[e.progress.length - 1] === a.line) return e;
        return { ...e, progress: [...e.progress, a.line].slice(-MAX_PROGRESS) };
      });
    case "group":
      return patch(state, a.id, (e) => {
        const groups = applyGroupEvent(e.groups, a.event);
        const add = a.line !== undefined && e.progress[e.progress.length - 1] !== a.line;
        if (groups === e.groups && !add) return e;
        return {
          ...e,
          ...(groups ? { groups } : {}),
          ...(add ? { progress: [...e.progress, a.line!].slice(-MAX_PROGRESS) } : {}),
        };
      });
    case "partial-kept":
      return patch(state, a.id, (e) => (e.partial === "ask" ? { ...e, partial: "kept" } : e));
    case "done":
      return patch(state, a.id, (e) => ({
        ...e,
        status: "done",
        files: a.files,
        ...(a.groups ? { groups: a.groups, ...(isPartial(a.groups) ? { partial: "ask" as const } : {}) } : {}),
        ...(a.summary !== undefined ? { summary: a.summary } : {}),
        ...(a.headline !== undefined ? { headline: a.headline } : {}),
        ...(a.findings ? { findings: a.findings } : {}),
        ...(a.diffs ? { diffs: a.diffs } : {}),
        ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
      }));
    case "failed":
      return patch(state, a.id, (e) => ({
        ...e,
        status: a.reason === "cancelled" ? "stopped" : "error",
        error: a.message,
        ...(a.reason ? { reason: a.reason } : {}),
      }));
  }
}

/** The thread action for one streamed edit event, if any (progress lines and the server id). */
export function eventAction(id: string, e: EditStreamEvent, describe: (e: EditStreamEvent) => string | null): ThreadAction | null {
  if (e.type === "thread" && typeof (e as { id?: unknown }).id === "string") {
    return { type: "assign", id, serverId: (e as unknown as { id: string }).id };
  }
  const line = describe(e);
  // A parallel multi-select (#1367): the event also says which call it is about.
  if (e.type === "group" || (e.type === "agent-output" && e.group)) return { type: "group", id, event: e, ...(line ? { line } : {}) };
  return line ? { type: "progress", id, line } : null;
}

/** The path an edit took, as the designer reads it on the change (#1494). */
export interface PathLabel {
  /** `Direct`, `Scoped`, `Open`, or `Open (needed a wider search)` when the scoped run was not enough. */
  path: string;
  /** `0.2 s`, `8.4 s`, `31 s`: one decimal under ten seconds, whole seconds from there. */
  time: string;
  /** The edit ran on the agent kept warm for the session. */
  warm: boolean;
  /** The whole line: `Scoped · 8.4 s`, `Scoped · 8.4 s · warm`. */
  text: string;
}

const PATH_NAME: Record<EditTiming["mode"], string> = { direct: "Direct", scoped: "Scoped", open: "Open" };

/** The time on a thread entry: core's `formatSeconds`, without the decimal once it stops mattering (10 s and up). */
export function entrySeconds(ms: number): string {
  return Number.isFinite(ms) && ms >= 9950 ? `${Math.round(ms / 1000)} s` : formatSeconds(ms);
}

/** What a finished entry says about its edit, from the step's `timing`: the path, the time, and `warm`. */
export function pathLabel(t: EditTiming): PathLabel {
  const path = `${PATH_NAME[t.mode] ?? String(t.mode)}${t.widened ? " (needed a wider search)" : ""}`;
  const time = entrySeconds(timingTotalMs(t));
  const warm = t.warm === true;
  return { path, time, warm, text: `${path} · ${time}${warm ? " · warm" : ""}` };
}

/** True while some entry is still running (the UI polls the server then, e.g. after a reload). */
export function hasRunning(s: ThreadState): boolean {
  return s.entries.some((e) => e.status === "running");
}

/** Prompt history for ↑ / ↓: the session's prompts, oldest first, without repeats in a row. */
export function promptHistory(s: ThreadState): string[] {
  const out: string[] = [];
  for (const e of s.entries) if (out[out.length - 1] !== e.prompt) out.push(e.prompt);
  return out;
}

/**
 * One ↑ (`dir: -1`) / ↓ (`dir: 1`) press in the composer. `at` is the history index being
 * shown (null = not walking). Answers the new index and value; null when the key should do
 * nothing (a typed prompt is never replaced, and ↓ at the newest prompt goes back to empty).
 */
export function walkHistory(
  list: string[],
  at: number | null,
  value: string,
  dir: -1 | 1,
): { at: number | null; value: string } | null {
  if (!list.length) return null;
  const walking = at !== null && list[at] === value;
  if (!walking && value.trim() !== "") return null;
  if (!walking) return dir === -1 ? { at: list.length - 1, value: list[list.length - 1]! } : null;
  const next = at! + dir;
  if (next < 0) return null;
  if (next >= list.length) return { at: null, value: "" };
  return { at: next, value: list[next]! };
}

/** What "Edit and rerun" does to the old step first, so History stays linear. */
export function rerunMove(entry: ThreadEntry, cur: number | undefined): { action: "undo" } | { action: "drop"; n: number } | null {
  if (entry.step === undefined) return null;
  if (cur !== undefined && entry.step === cur) return { action: "undo" };
  return { action: "drop", n: entry.step };
}

/** Keep only well-formed entries from the server's JSON. */
export function parseThread(v: unknown): ThreadEntry[] {
  if (!v || typeof v !== "object") return [];
  const list = (v as { entries?: unknown }).entries;
  if (!Array.isArray(list)) return [];
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const out: ThreadEntry[] = [];
  for (const raw of list as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const sel = r.selection as Record<string, unknown> | undefined;
    const status = r.status;
    if (typeof r.id !== "string" || typeof r.prompt !== "string" || !sel || typeof sel.src !== "string") continue;
    if (status !== "running" && status !== "done" && status !== "error" && status !== "stopped") continue;
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
    const selection: ThreadSelection = { src: sel.src };
    if (typeof sel.component === "string") selection.component = sel.component;
    if (typeof sel.usage === "string") selection.usage = sel.usage;
    if (sel.scope === "instance" || sel.scope === "component") selection.scope = sel.scope;
    if (typeof sel.definition === "string") selection.definition = sel.definition;
    if (typeof sel.uses === "number") selection.uses = sel.uses;
    if (sel.props && typeof sel.props === "object" && !Array.isArray(sel.props)) selection.props = sel.props as Record<string, unknown>;
    if (Array.isArray(sel.also)) {
      const also = (sel.also as unknown[]).flatMap((a) => {
        if (!a || typeof a !== "object" || typeof (a as { src?: unknown }).src !== "string") return [];
        const x = a as Record<string, unknown>;
        return [
          {
            src: x.src as string,
            ...(typeof x.component === "string" ? { component: x.component } : {}),
            ...(typeof x.usage === "string" ? { usage: x.usage } : {}),
            // Their components (#1368): kept so Retry reruns the edit on the same definitions.
            ...(x.scope === "instance" || x.scope === "component" ? { scope: x.scope as "instance" | "component" } : {}),
            ...(typeof x.definition === "string" ? { definition: x.definition } : {}),
            ...(typeof x.uses === "number" ? { uses: x.uses } : {}),
          },
        ];
      });
      if (also.length) selection.also = also;
    }
    const e: ThreadEntry = { id: r.id, prompt: r.prompt, selection, status, progress: strings(r.progress), files: strings(r.files) };
    for (const k of ["summary", "headline", "error", "reason", "replaces", "replacedBy", "startedAt"] as const) {
      const s = str(r[k]);
      if (s !== undefined) e[k] = s;
    }
    if (Array.isArray(r.findings)) e.findings = r.findings as Finding[];
    if (typeof r.durationMs === "number") e.durationMs = r.durationMs;
    const timing = parseEditTiming(r.timing);
    if (timing) e.timing = timing;
    if (typeof r.step === "number") e.step = r.step;
    if (r.undone === true) e.undone = true;
    const images = parseImages(r.images);
    if (images) e.images = images;
    out.push(e);
  }
  return out;
}

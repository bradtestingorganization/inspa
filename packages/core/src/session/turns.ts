/**
 * History as a conversation (#879, master doc › C11 · History and changes; `@inspa/protocol` history-turns.ts).
 *
 * Maps what the session already records to the sheet's entries; nothing else is stored:
 * - a run's steps (`runId`, stamped by the edit API) and the held runs of that run the designer skipped
 *   (`session.skipped`) are one **prompt turn**; a `prompt` step with no `runId` (saved before #879) is a turn alone;
 * - a `variant` step is a **pick**;
 * - every other step (inspector, text, move, tokens, insert, swap, duplicate, delete, component, manual, revert) is a
 *   **direct edit**.
 * Each step is one **change**; a skipped run is a change with status `skipped` and `rerun` ("Run it now"). A step a
 * later `revert` step took back (`reverts`) is `reverted`, unless that revert step was itself undone.
 *
 * Drafts (Decisions › Files, not modes): `isDraft(src)` true for an entry's element strips every file name from it.
 */
import type { HistoryChange, HistoryEntry, SessionHistory, StepAuthor, StepCheck } from "@inspa/protocol";
import type { Checkpoint, Session, SkippedRun } from "./session.js";

export interface HistoryOptions {
  /** True when the element (`file:line:col`, or none) is on a draft canvas: its entry carries no file names. */
  isDraft?: (src: string | undefined, files?: readonly string[]) => boolean;
  /** Element shots per step (urls): the change's before and after, cropped to its element. */
  shots?: ReadonlyMap<number, { before?: string; after?: string }>;
  /** Files each step changed, by step number. */
  files?: ReadonlyArray<string[] | undefined>;
}

type Source = Pick<Session, "checkpoints" | "cur"> & Partial<Pick<Session, "id" | "skipped">>;

const DIRECT_WHAT: Record<string, HistoryChange["what"]> = {
  text: "text",
  inspector: "style",
  tokens: "style",
  move: "structure",
  insert: "structure",
  swap: "structure",
  duplicate: "structure",
  delete: "structure",
  component: "structure",
};

/** Paths and `file:line` locations in a sentence, for draft entries. */
const PATH_RE = /(?:[\w@.~-]+\/)*[\w@.-]+\.(?:tsx?|jsx?|mjs|cjs|css|scss|sass|less|html?|json|mdx?|vue|svelte|astro)(?::\d+)*/gi;

/** A sentence with its file names taken out (drafts). */
export function withoutPaths(text: string): string {
  return text
    .replace(PATH_RE, "")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** A check result as a draft shows it: findings without `file`/`line`, messages without paths, no shot paths. */
function draftResult(r: StepCheck["result"]): StepCheck["result"] {
  const { shots: _shots, ...rest } = r;
  return {
    ...rest,
    findings: r.findings.map(({ file: _file, line: _line, ...f }) => ({ ...f, message: withoutPaths(f.message) || f.kind })),
  };
}

function draftCheck(c: StepCheck): StepCheck {
  return { ...c, result: draftResult(c.result), ...(c.first ? { first: draftResult(c.first) } : {}) };
}

function parseSrc(src: string | undefined): { file?: string; line?: number } {
  if (!src) return {};
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src);
  if (!m) return { file: src };
  return { file: m[1]!, line: Number(m[2]) };
}

function who(c: Pick<Checkpoint, "author" | "model">): StepAuthor | undefined {
  const a = { ...(c.author ?? {}) };
  if (!a.model && c.model) a.model = c.model;
  return a.person || a.agent || a.model ? a : undefined;
}

/** Which step took each step back: revert steps still in the files only. */
function revertedBy(s: Source): Map<number, number> {
  const out = new Map<number, number>();
  s.checkpoints.forEach((c, n) => {
    if (n < 1 || n > s.cur || c.kind !== "revert") return;
    for (const r of c.reverts ?? []) if (!out.has(r) && r < n) out.set(r, n);
  });
  return out;
}

function stepChange(c: Checkpoint, n: number, by: Map<number, number>, opts: HistoryOptions, draft: boolean): HistoryChange {
  const title = (c.summary ?? c.prompt ?? c.kind).replace(/\s+/g, " ").trim();
  const { file, line } = parseSrc(c.src);
  const files = opts.files?.[n];
  const shots = opts.shots?.get(n);
  const reverted = by.get(n);
  return {
    id: `s${n}`,
    step: n,
    ...(reverted ? { revertedBy: reverted } : {}),
    title: draft ? withoutPaths(title) : title,
    element: {
      ...(c.component ? { component: c.component } : {}),
      ...(c.src && !draft ? { selector: c.src } : {}),
      ...(c.route ? { screen: c.route } : {}),
    },
    what: DIRECT_WHAT[c.kind] ?? "style",
    ...(c.before !== undefined ? { before: c.before } : {}),
    ...(c.after !== undefined ? { after: c.after } : {}),
    ...(c.tokens?.length ? { tokens: [...c.tokens] } : {}),
    ...(!draft && file ? { file } : !draft && files?.[0] ? { file: files[0] } : {}),
    ...(!draft && line ? { line } : {}),
    ...(!draft && files?.length ? { files: [...files] } : {}),
    screens: c.route ? [c.route] : [],
    status: reverted ? "reverted" : "landed",
    behaviourChange: !!c.behaviourChange?.reasons.length,
    ...(shots && (shots.before || shots.after) ? { shots: { ...shots } } : {}),
  };
}

function skippedChange(k: SkippedRun, draft: boolean): HistoryChange {
  const title = (k.summary ?? k.prompt).replace(/\s+/g, " ").trim();
  const { file, line } = parseSrc(k.src);
  return {
    id: `k${k.runId}`,
    title: draft ? withoutPaths(title) : title,
    element: {
      ...(k.component ? { component: k.component } : {}),
      ...(k.src && !draft ? { selector: k.src } : {}),
      ...(k.route ? { screen: k.route } : {}),
    },
    what: "structure",
    ...(!draft && (file ?? k.files[0]) ? { file: file ?? k.files[0]! } : {}),
    ...(!draft && line ? { line } : {}),
    ...(!draft && k.files.length ? { files: [...k.files] } : {}),
    screens: k.route ? [k.route] : [],
    status: "skipped",
    behaviourChange: k.reasons.includes("behaviour") || !!k.behaviour?.length,
    rerun: {
      prompt: draft ? withoutPaths(k.prompt) : k.prompt,
      ...(k.src && !draft ? { src: k.src } : {}),
      ...(k.component ? { component: k.component } : {}),
      ...(k.route ? { route: k.route } : {}),
    },
  };
}

/** The session's History entries, oldest first. */
export function historyEntries(s: Source, opts: HistoryOptions = {}): HistoryEntry[] {
  const isDraft = opts.isDraft ?? (() => false);
  const by = revertedBy(s);
  const entries: HistoryEntry[] = [];
  const turns = new Map<string, Extract<HistoryEntry, { kind: "prompt" }>>();
  const clean = (t: string, draft: boolean) => (draft ? withoutPaths(t) : t);

  for (let n = 1; n < s.checkpoints.length; n++) {
    const c = s.checkpoints[n]!;
    const draft = isDraft(c.src, opts.files?.[n]);
    const change = stepChange(c, n, by, opts, draft);
    const base = { at: c.at, day: c.at.slice(0, 10), ...(who(c) ? { who: who(c)! } : {}), here: false };
    if (c.kind === "prompt") {
      const turn = c.runId ? turns.get(c.runId) : undefined;
      if (turn) {
        turn.steps.push(n);
        turn.changes.push(change);
        if (c.summary) turn.reply = clean(c.summary, draft);
        if (c.check) {
          turn.check = draft ? draftCheck(c.check) : c.check;
          const share = c.check.result.score.share;
          if (share !== undefined) turn.onSystem = Math.round(share * 100);
        }
        const cost = c.usage?.costUsd;
        if (typeof cost === "number") turn.costUsd = (turn.costUsd ?? 0) + cost;
        continue;
      }
      const share = c.check?.result.score.share;
      const cost = c.usage?.costUsd;
      const t: Extract<HistoryEntry, { kind: "prompt" }> = {
        kind: "prompt",
        id: c.runId ? `r${c.runId}` : `s${n}`,
        ...base,
        steps: [n],
        changes: [change],
        prompt: clean(c.prompt ?? c.summary ?? "", draft),
        target: {
          ...(c.component ? { component: c.component } : {}),
          ...(c.src && !draft ? { selector: c.src } : {}),
          ...(c.route ? { screen: c.route } : {}),
        },
        mentions: (c.also ?? []).map((a) => ({ ...(a.component ? { component: a.component } : {}), ...(!draft ? { selector: a.src } : {}) })),
        ...(c.author?.agent ? { agent: c.author.agent } : {}),
        ...(c.summary ? { reply: clean(c.summary, draft) } : {}),
        ...(c.check ? { check: draft ? draftCheck(c.check) : c.check } : {}),
        ...(share !== undefined ? { onSystem: Math.round(share * 100) } : {}),
        ...(typeof cost === "number" ? { costUsd: cost } : {}),
      };
      if (c.runId) turns.set(c.runId, t);
      entries.push(t);
    } else if (c.kind === "variant") {
      entries.push({
        kind: "pick",
        id: `s${n}`,
        ...base,
        steps: [n],
        changes: [change],
        optionSet: clean(c.prompt ?? c.summary ?? "", draft),
        ...(c.vote ? { votes: { ...c.vote } } : {}),
      });
    } else {
      entries.push({
        kind: "direct",
        id: `s${n}`,
        ...base,
        steps: [n],
        changes: [change],
        element: { ...change.element },
        summary: change.title,
      });
    }
  }

  for (const k of s.skipped ?? []) {
    const draft = isDraft(k.src, k.files);
    const change = skippedChange(k, draft);
    const turn = turns.get(k.runId);
    if (turn) {
      turn.changes.push(change);
      continue;
    }
    const t: Extract<HistoryEntry, { kind: "prompt" }> = {
      kind: "prompt",
      id: `r${k.runId}`,
      at: k.at,
      day: k.at.slice(0, 10),
      ...(k.author ? { who: { ...k.author } } : {}),
      here: false,
      steps: [],
      changes: [change],
      prompt: clean(k.prompt, draft),
      target: { ...change.element },
      mentions: [],
      ...(k.author?.agent ? { agent: k.author.agent } : {}),
    };
    turns.set(k.runId, t);
    entries.push(t);
  }

  entries.sort((a, b) => a.at.localeCompare(b.at));
  // "You are here": the newest entry whose steps are all in the files.
  let here: HistoryEntry | undefined;
  for (const e of entries) if (e.steps.length && Math.max(...e.steps) <= s.cur) here = e;
  if (here) here.here = true;
  return entries;
}

/** `GET /api/session/history`: the entries newest first, in day groups, with the History button's counts. */
export function sessionHistory(s: Source | undefined, opts: HistoryOptions = {}): SessionHistory {
  if (!s) return { session: null, cur: 0, days: [], counts: { entries: 0, changes: 0 } };
  const entries = historyEntries(s, opts).reverse();
  const days: SessionHistory["days"] = [];
  for (const e of entries) {
    const last = days[days.length - 1];
    if (last && last.day === e.day) last.entries.push(e);
    else days.push({ day: e.day, entries: [e] });
  }
  return { session: s.id ?? null, cur: s.cur, days, counts: historyCounts(s, entries) };
}

/** The History button's counts: entries, and the changes that are in the files now. */
export function historyCounts(s: Pick<Session, "cur">, entries: readonly HistoryEntry[]): { entries: number; changes: number } {
  let changes = 0;
  for (const e of entries) for (const c of e.changes) if (c.status === "landed" && c.step !== undefined && c.step <= s.cur) changes++;
  return { entries: entries.length, changes };
}

/** The entry a step (or a skipped run) belongs to. */
export function entryOf(entries: readonly HistoryEntry[], ref: { step?: number; runId?: string }): HistoryEntry | undefined {
  return entries.find((e) => (ref.step !== undefined && e.steps.includes(ref.step)) || (ref.runId !== undefined && e.id === `r${ref.runId}`));
}

/**
 * The steps "Revert this turn" undoes (#879): its changes that are in the files and not taken back yet. Reverting
 * them is one new step (`revertSteps`); a turn with none left has nothing to revert.
 */
export function turnRevertSteps(entry: HistoryEntry, cur: number): number[] {
  return entry.changes.filter((c) => c.status === "landed" && c.step !== undefined && c.step <= cur).map((c) => c.step!);
}

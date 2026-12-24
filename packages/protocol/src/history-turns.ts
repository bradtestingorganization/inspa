/**
 * History as a conversation (#879, master doc › Canvas screens › C11 · History and changes, C11 · One change opened;
 * E12 SF-10's rules still hold). The session's History, read as entries the History and changes sheet lists, newest
 * first and grouped by day:
 *
 * - a **prompt turn**: a prompt, the agent's reply and the changes its run made (every step of one run, plus the
 *   behaviour changes the designer skipped);
 * - a **direct edit**: one write the designer made with no agent (inspector, text, move, tokens, …);
 * - a **pick**: an option picked from a set, with its votes.
 *
 * Built by core (`historyEntries`) from what the session already records: its steps (each a commit on the session,
 * `runId` ties a run's steps together), the runs held for approval and then skipped, and revert steps (`reverts`).
 * There is no second store. Each **change** is one step (or one skipped run): it can be opened and reverted on its
 * own (`POST /api/session/revert { n }`), and a whole turn too (`{ steps }`), each as one new step, never a rewrite.
 *
 * Drafts (Decisions › Files, not modes): an entry made on a draft canvas carries no file names, no code and no git
 * words: no `file`, `line`, `src` or `files`, and its texts are cleaned of paths.
 */

import { z } from "zod";
import { StepAuthorSchema, StepVoteSchema } from "./history.js";
import { StepCheckSchema } from "./check.js";

const StepId = z.number().int().min(1);

/** What a change changed (C11 › One change opened › Style / Text / …). */
export const ChangeWhatSchema = z.enum(["style", "text", "prop", "structure"]);
export type ChangeWhat = z.infer<typeof ChangeWhatSchema>;

/** Where a change stands: in the files, skipped (a behaviour change the designer said no to), or taken back. */
export const ChangeStatusSchema = z.enum(["landed", "skipped", "reverted"]);
export type ChangeStatus = z.infer<typeof ChangeStatusSchema>;

/** Before and after shots of the change, cropped to its element (urls under `/api/session/shots/`). */
export const ChangeShotsSchema = z.object({
  before: z.string().optional(),
  after: z.string().optional(),
});

/** The run a skipped behaviour change would start again ("Run it now"): `POST /api/edit` with this target. */
export const ChangeRerunSchema = z.object({
  prompt: z.string(),
  src: z.string().optional(),
  component: z.string().optional(),
  route: z.string().optional(),
});

/** One change: one step of the session, or one skipped run. */
export const HistoryChangeSchema = z.object({
  /** `s<n>` for a step, `k<run id>` for a skipped run. */
  id: z.string().min(1),
  /** The step that made it (absent when skipped). */
  step: StepId.optional(),
  /** The step that took it back, when `status` is `reverted`. */
  revertedBy: StepId.optional(),
  /** One line naming the change (the step's summary, else its prompt). */
  title: z.string(),
  element: z.object({
    component: z.string().optional(),
    /** `file:line[:col]`; repo files only (never on a draft). */
    selector: z.string().optional(),
    /** The screen (app route) it was made on. */
    screen: z.string().optional(),
  }),
  what: ChangeWhatSchema,
  /** Before and after values, when the write recorded them (direct edits do; agent steps don't). */
  before: z.string().optional(),
  after: z.string().optional(),
  tokens: z.array(z.string()).optional(),
  /** Repo files only: the first file it changed, and the line its element starts on. */
  file: z.string().optional(),
  line: z.number().int().min(1).optional(),
  /** Every file it changed (repo files only). */
  files: z.array(z.string()).optional(),
  /** Screens it is used on: the routes the change was seen on. */
  screens: z.array(z.string()),
  status: ChangeStatusSchema,
  /** Visual only (#239): it changes how the app behaves. */
  behaviourChange: z.boolean(),
  shots: ChangeShotsSchema.optional(),
  /** Skipped behaviour change only: how to run it now as a new run with the same target. */
  rerun: ChangeRerunSchema.optional(),
});
export type HistoryChange = z.infer<typeof HistoryChangeSchema>;

const EntryBase = {
  /** Stable while the session lasts: `r<run id>` for a run's turn, `s<n>` for an entry of one step. */
  id: z.string().min(1),
  /** Who asked, which agent made it. */
  who: StepAuthorSchema.optional(),
  /** ISO time of its first step. */
  at: z.string(),
  /** Day it belongs to, `YYYY-MM-DD` (UTC), for the sheet's day headings. */
  day: z.string(),
  /** The session steps it is made of, oldest first. */
  steps: z.array(StepId),
  changes: z.array(HistoryChangeSchema),
  /** The files are at (or after) this entry's last step: the "You are here" line goes above it. */
  here: z.boolean(),
};

export const PromptTurnSchema = z.object({
  kind: z.literal("prompt"),
  ...EntryBase,
  prompt: z.string(),
  /** The element the prompt was about. */
  target: z.object({ component: z.string().optional(), selector: z.string().optional(), screen: z.string().optional() }),
  /** Other elements the same prompt ran on (multi-select). */
  mentions: z.array(z.object({ component: z.string().optional(), selector: z.string().optional() })),
  agent: z.string().optional(),
  /** The agent's reply: the summary of what it did. */
  reply: z.string().optional(),
  /** The check pass of its last checked step. */
  check: StepCheckSchema.optional(),
  /** On-system score 0..100 of that check, when it scored one. */
  onSystem: z.number().min(0).max(100).optional(),
  /** Dollars, when the provider reported them. */
  costUsd: z.number().min(0).optional(),
});

export const DirectEditEntrySchema = z.object({
  kind: z.literal("direct"),
  ...EntryBase,
  element: z.object({ component: z.string().optional(), selector: z.string().optional(), screen: z.string().optional() }),
  /** What the edit says it did ("Padding on StatusPill: space-3 → space-2"). */
  summary: z.string(),
  before: z.string().optional(),
  after: z.string().optional(),
});

export const PickEntrySchema = z.object({
  kind: z.literal("pick"),
  ...EntryBase,
  /** The option set's prompt. */
  optionSet: z.string(),
  votes: StepVoteSchema.optional(),
  /** How many losing takes were kept as explore drafts, when known. */
  keptDrafts: z.number().int().min(0).optional(),
});

export const HistoryEntrySchema = z.discriminatedUnion("kind", [PromptTurnSchema, DirectEditEntrySchema, PickEntrySchema]);
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;
export type PromptTurn = z.infer<typeof PromptTurnSchema>;
export type DirectEditEntry = z.infer<typeof DirectEditEntrySchema>;
export type PickEntry = z.infer<typeof PickEntrySchema>;

/** `GET /api/session/history`: the entries, newest first, in day groups (newest day first). */
export const SessionHistorySchema = z.object({
  session: z.string().nullable(),
  cur: z.number().int().min(0),
  days: z.array(z.object({ day: z.string(), entries: z.array(HistoryEntrySchema) })),
  /** Counts for the History button: entries, and changes still in the files. */
  counts: z.object({ entries: z.number().int().min(0), changes: z.number().int().min(0) }),
});
export type SessionHistory = z.infer<typeof SessionHistorySchema>;

/**
 * The steps up to `cur` that changed the app and still do, in order. A step that was undone and the step that undid it
 * don't count, nor does work outside the app (`inApp`; by default Inspa's own folder: a prototype isn't in the app).
 */
export function stepsInApp(
  steps: ReadonlyArray<{ n: number; files?: readonly string[]; reverts?: readonly number[] }>,
  cur: number,
  inApp: (file: string) => boolean = (f) => !f.startsWith("inspa/"),
): number[] {
  const undone = new Set<number>();
  const out: number[] = [];
  for (const s of steps.filter((x) => x.n > 0 && x.n <= cur).sort((a, b) => b.n - a.n)) {
    if (undone.has(s.n)) continue;
    if (s.reverts?.length) s.reverts.forEach((n) => undone.add(n));
    else if (!s.files || s.files.some(inApp)) out.unshift(s.n);
  }
  return out;
}

/**
 * The steps the files at step `cur` are made of, oldest first (never 0, the start). A step made after an undo stands on
 * the step it was made at: `back` on the step before it says which, and what was undone in between is left out.
 */
export function stepsTaken(steps: ReadonlyArray<{ n: number; back?: number | undefined }>, cur: number): number[] {
  const back = new Map(steps.flatMap((s) => (s.back === undefined ? [] : [[s.n, s.back] as const])));
  const out: number[] = [];
  for (let n = cur; n > 0; ) {
    const to = back.get(n);
    if (to === undefined) out.unshift(n);
    n = to ?? n - 1;
  }
  return out;
}

/** How many {@link stepsInApp}. */
export function changesInApp(steps: Parameters<typeof stepsInApp>[0], cur: number): number {
  return stepsInApp(steps, cur).length;
}

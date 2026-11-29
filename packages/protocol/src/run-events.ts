/**
 * Run events (#314, master doc › Canvas screens › E00 Editor overhaul and C05 Agent, PANEL-Actions › P0-6 "dollars
 * per run beside every run"): what the daemon tells the editor about each agent run, so the run cards above the
 * command bar and the inspector's run view can show its step, its agent and what it has cost so far.
 *
 * A card reads "Overdue rows louder · $0.04 / Claude Code · InvoiceTable.tsx · step 2 of 3"; a queued one "Waiting:
 * Maya's run holds StatusPill"; a run over several targets "3 landed · 1 needs you". The inspector adds the plan (done,
 * now, next) and "This run $0.04 · Today $1.12 of $5.00 cap".
 *
 * Four events, each about one run (`runId`), each with its time and, for a follow-up, `parentRunId` (#197):
 * - `run.created`: a run exists: its prompt, author (person, agent, model), targets and plan, and where it starts
 *   (`queued` behind a lease, `waiting`, or `running`).
 * - `run.state`: it moved to another run state (`docs/architecture.md`, run record). `needsApproval` marks a run held
 *   for the designer (ask first, #142); the card's "needs you" comes from it, never from the state value alone.
 * - `run.progress`: where it is: the plan step it is on (`step 2 of 3`), how many of its parts are done, the file it
 *   is in now and what it is doing ("Editing InvoiceTable.tsx").
 * - `run.cost`: what it has cost so far (`usage`, the whole run's total up to now, not a delta) and, when the daemon
 *   keeps a daily total, today's spend against the cap. A cost the provider did not report stays absent, never 0.
 *
 * {@link applyRunEvent} folds the events into {@link RunCard}s, the session store's mirror of the runs, so the
 * daemon, the editor and Cloud read one stream the same way. {@link editRunEvents} turns today's edit stream
 * (`POST /api/edit`, core `EditEvent`) into run events, so the cards work with the one run inspa makes today, before
 * the run scheduler (#13) emits these itself.
 */

import { z } from "zod";
import { AgentUsageSchema, EditEventSchema, EditStreamLineSchema } from "./commands/agent-edit.js";
import { RunAuthorSchema, RunIdRefSchema, RunStateSchema } from "./commands/run-follow-up.js";
import { NeedsApprovalSchema } from "./commands/runs.js";

/** The most plan steps a run shows (core's planner keeps at most 12). */
export const MAX_RUN_PLAN_STEPS = 12;
/** The most targets a run card keeps (a multi-selection edit takes 20 elements). */
export const MAX_RUN_TARGETS = 20;
/** How long a card's one-line texts may be; {@link editRunEvents} cuts longer ones with "…". */
export const MAX_RUN_LINE = 200;

/** One line of text for a card: not blank, no line break. */
const LineSchema = z
  .string()
  .max(MAX_RUN_LINE)
  .refine((s) => s.trim() !== "" && !/[\r\n]/.test(s), "one line, not blank");

/** The states a run can start in. */
export const RunStartStateSchema = z.enum(["queued", "waiting", "running"]);

/** States a run has ended in: only `run.cost` (its final usage) still changes its card. */
export const ENDED_RUN_STATES = ["landed", "failed", "stopped"] as const satisfies readonly z.infer<typeof RunStateSchema>[];

/** The plan step a run is on: `n` of `of`, 1-based, with the step's own words when known. */
export const RunStepSchema = z
  .object({
    n: z.number().int().positive(),
    of: z.number().int().positive().max(MAX_RUN_PLAN_STEPS),
    title: LineSchema.optional(),
  })
  .refine((s) => s.n <= s.of, "step n of at most `of`");

/**
 * A run made of parts that go at the same time (a multi-file multi-selection, one prompt over several screens): how
 * many there are, and how many are done and failed. Not steps: parts finish in any order.
 */
export const RunPartsSchema = z
  .object({
    of: z.number().int().positive(),
    done: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  })
  .refine((p) => p.done + p.failed <= p.of, "done and failed add up to at most `of`");

/** What a queued run waits for: who holds the lease (`Maya`, `Claude Code`) and on what (`StatusPill`). */
export const RunWaitSchema = z.object({
  /** The run that holds it, when it is a run. */
  runId: RunIdRefSchema.optional(),
  holder: LineSchema,
  scope: LineSchema,
});

/** Today's agent spend on this machine, in dollars, and the daily cap when one is set. */
export const RunSpendSchema = z.object({
  usd: z.number().nonnegative(),
  capUsd: z.number().positive().optional(),
});

const RunEventBase = {
  runId: RunIdRefSchema,
  /** ISO timestamp. */
  at: z.string().min(1),
  /** A follow-up (#197): the run it follows. */
  parentRunId: RunIdRefSchema.optional(),
};

export const RunCreatedEventSchema = z.object({
  type: z.literal("run.created"),
  ...RunEventBase,
  prompt: z.string().refine((s) => s.trim() !== "", "a prompt"),
  author: RunAuthorSchema,
  state: RunStartStateSchema,
  /** The elements asked about, `file:line[:col]`. */
  targets: z.array(z.string().min(1)).max(MAX_RUN_TARGETS).optional(),
  /** The plan's steps, in order (Plan first, #736), when the run has one. */
  plan: z.array(LineSchema).min(1).max(MAX_RUN_PLAN_STEPS).optional(),
  /** With `queued`: what it waits for. */
  waitingOn: RunWaitSchema.optional(),
});

export const RunStateEventSchema = z.object({
  type: z.literal("run.state"),
  ...RunEventBase,
  state: RunStateSchema,
  /** With `queued`: what it waits for now. */
  waitingOn: RunWaitSchema.optional(),
  /** Held for the designer (ask first): why, and where its step is kept. */
  needsApproval: NeedsApprovalSchema.optional(),
  /** The run's own short title once it has one (the agent's headline): the card shows it instead of the prompt. */
  headline: LineSchema.optional(),
  /** With `failed` or `stopped`: why, in a sentence. */
  message: z.string().max(1000).optional(),
});

export const RunProgressEventSchema = z.object({
  type: z.literal("run.progress"),
  ...RunEventBase,
  step: RunStepSchema.optional(),
  parts: RunPartsSchema.optional(),
  /** The file it is in now, root-relative. */
  file: z.string().min(1).optional(),
  /** What it is doing now: "Editing InvoiceTable.tsx". */
  activity: LineSchema.optional(),
});

export const RunCostEventSchema = z.object({
  type: z.literal("run.cost"),
  ...RunEventBase,
  /** The run's usage so far: the total, not what changed since the last event. */
  usage: AgentUsageSchema,
  today: RunSpendSchema.optional(),
});

/** One run event, as the daemon sends it on the event socket. */
export const RunEventSchema = z.discriminatedUnion("type", [RunCreatedEventSchema, RunStateEventSchema, RunProgressEventSchema, RunCostEventSchema]);
export type RunEvent = z.infer<typeof RunEventSchema>;

/** The run event types, in the order a run sends them first. */
export const RUN_EVENT_TYPES = ["run.created", "run.state", "run.progress", "run.cost"] as const satisfies readonly RunEvent["type"][];

/** One run as its card and the inspector show it: the fold of its events. */
export const RunCardSchema = z.object({
  id: RunIdRefSchema,
  parentRunId: RunIdRefSchema.optional(),
  prompt: z.string(),
  headline: LineSchema.optional(),
  author: RunAuthorSchema,
  state: RunStateSchema,
  targets: z.array(z.string()).optional(),
  plan: z.array(LineSchema).optional(),
  step: RunStepSchema.optional(),
  parts: RunPartsSchema.optional(),
  file: z.string().optional(),
  activity: LineSchema.optional(),
  waitingOn: RunWaitSchema.optional(),
  needsApproval: NeedsApprovalSchema.optional(),
  usage: AgentUsageSchema.optional(),
  today: RunSpendSchema.optional(),
  message: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RunCard = z.infer<typeof RunCardSchema>;

/** The run has ended: landed, failed or stopped. */
export function isRunEnded(state: RunCard["state"]): boolean {
  return (ENDED_RUN_STATES as readonly string[]).includes(state);
}

/** Copy `obj` without the keys whose value is undefined, so a card never carries `key: undefined`. */
function defined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function applyToCard(card: RunCard, e: Exclude<RunEvent, { type: "run.created" }>): RunCard {
  const ended = isRunEnded(card.state);
  switch (e.type) {
    case "run.cost":
      return defined({ ...card, usage: e.usage, today: e.today ?? card.today, updatedAt: e.at });
    case "run.progress":
      if (ended) return card;
      return defined({
        ...card,
        step: e.step ?? card.step,
        parts: e.parts ?? card.parts,
        file: e.file ?? card.file,
        activity: e.activity ?? card.activity,
        updatedAt: e.at,
      });
    case "run.state": {
      if (ended) return card;
      const endsNow = isRunEnded(e.state);
      return defined({
        ...card,
        state: e.state,
        headline: e.headline ?? card.headline,
        // What it waits for only means something while it is queued.
        waitingOn: e.state === "queued" ? (e.waitingOn ?? card.waitingOn) : undefined,
        // Held for the designer while it waits; any other state ends the hold.
        needsApproval: e.needsApproval ?? (e.state === "waiting" ? card.needsApproval : undefined),
        // Nothing is going on in an ended run.
        activity: endsNow ? undefined : card.activity,
        message: e.message ?? card.message,
        updatedAt: e.at,
      });
    }
  }
}

/**
 * The cards after one event, in the order the runs were created. `run.created` adds a card (a repeated one is
 * ignored); any other event changes its run's card, and is ignored for a run with no card (created before the
 * editor connected) and, except `run.cost`, for a run that has ended. Returns `cards` itself when nothing changed.
 */
export function applyRunEvent(cards: readonly RunCard[], e: RunEvent): readonly RunCard[] {
  const i = cards.findIndex((c) => c.id === e.runId);
  if (e.type === "run.created") {
    if (i !== -1) return cards;
    const card: RunCard = defined({
      id: e.runId,
      parentRunId: e.parentRunId,
      prompt: e.prompt,
      author: e.author,
      state: e.state,
      targets: e.targets,
      plan: e.plan,
      waitingOn: e.state === "queued" ? e.waitingOn : undefined,
      createdAt: e.at,
      updatedAt: e.at,
    });
    return [...cards, card];
  }
  const card = cards[i];
  if (!card) return cards;
  const next = applyToCard(card, e);
  if (next === card) return cards;
  return cards.map((c, j) => (j === i ? next : c));
}

// ── today's edit stream as run events ──

type EditStreamItem = z.infer<typeof EditEventSchema> | z.infer<typeof EditStreamLineSchema>;

/** The first line of `s`, trimmed and cut to {@link MAX_RUN_LINE} with "…"; undefined when blank. */
function oneLine(s: string | undefined): string | undefined {
  const line = s?.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
  if (!line) return undefined;
  return line.length > MAX_RUN_LINE ? `${line.slice(0, MAX_RUN_LINE - 1).trimEnd()}…` : line;
}

export interface EditRunOptions {
  /** Who asked (the host's git `user.name`). */
  person?: string;
  /** The model the agent runs on, when known before the run reports it. */
  model?: string;
  /** The approved plan's steps (Plan first), when the edit carries one. */
  plan?: readonly string[];
  /** A follow-up's parent run. */
  parentRunId?: string;
}

/**
 * Turns one edit's stream (`POST /api/edit` with `Accept: application/x-ndjson`, or core `runEdit`'s events) into run
 * events, one call per item, in order. `at` is when the item arrived (only `started` carries its own time).
 *
 * - `started` → `run.created`, running, with the selection's elements as targets and the approved plan.
 * - The agent's `status`, `tool` and `file-changed` output → `run.progress` with what it is doing (and the file).
 *   Its prose (`text`) is left to the inspector's terminal.
 * - `group` (a multi-file multi-selection, one call per file at the same time) → `run.progress` with the parts done
 *   and failed. Parts are not steps: today's stream says nothing of plan steps, so `step` stays where it started.
 * - `done` → `run.cost` when the agent reported usage, then `run.state`: `landed`, or `waiting` with `needsApproval`
 *   when ask first held it.
 * - `error` → `run.state` `stopped` (cancelled) or `failed`, with its message.
 */
export function editRunEvents(options: EditRunOptions = {}): (item: EditStreamItem, at: string) => RunEvent[] {
  const parentRunId = options.parentRunId;
  const groups = new Map<number, "queued" | "running" | "done" | "failed">();
  let groupsOf = 0;
  const base = (runId: string, at: string) => (parentRunId ? { runId, at, parentRunId } : { runId, at });

  return (item, at) => {
    switch (item.type) {
      case "started": {
        const targets = [item.selection.src, ...(item.selection.also ?? []).map((a) => a.src)].slice(0, MAX_RUN_TARGETS);
        const plan = options.plan?.map(oneLine).filter((s): s is string => s !== undefined).slice(0, MAX_RUN_PLAN_STEPS);
        const author = defined({ person: options.person, agent: item.agent, model: options.model });
        return [
          defined({
            type: "run.created" as const,
            ...base(item.jobId, item.at),
            prompt: item.prompt,
            author,
            state: "running" as const,
            targets,
            plan: plan?.length ? plan : undefined,
          }),
        ];
      }
      case "agent-output": {
        const ev = item.event;
        if (ev.type === "text") return [];
        const activity = oneLine(ev.message);
        const file = ev.type === "file-changed" ? ev.file : undefined;
        if (!activity && !file) return [];
        return [defined({ type: "run.progress" as const, ...base(item.jobId, at), activity, file })];
      }
      case "group": {
        groups.set(item.index, item.state);
        groupsOf = Math.max(groupsOf, item.of);
        const states = [...groups.values()];
        const parts = { of: groupsOf, done: states.filter((s) => s === "done").length, failed: states.filter((s) => s === "failed").length };
        const file = item.state === "running" ? item.file : undefined;
        return [defined({ type: "run.progress" as const, ...base(item.jobId, at), parts, file })];
      }
      case "done": {
        const out: RunEvent[] = [];
        if (item.usage) out.push({ type: "run.cost", ...base(item.jobId, at), usage: item.usage });
        out.push(
          defined({
            type: "run.state" as const,
            ...base(item.jobId, at),
            state: item.needsApproval ? ("waiting" as const) : ("landed" as const),
            needsApproval: item.needsApproval,
            headline: oneLine(item.headline),
          }),
        );
        return out;
      }
      case "error":
        return [
          defined({
            type: "run.state" as const,
            ...base(item.jobId, at),
            state: item.reason === "cancelled" ? ("stopped" as const) : ("failed" as const),
            message: item.message.slice(0, 1000),
          }),
        ];
      default:
        return [];
    }
  };
}

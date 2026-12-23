/**
 * Commands: variants, N options of one prompt, each on its own branch, worktree and dev server (cli `api.ts`).
 * Plan the directions, make the set, retry one option or replace the others with variations of it, combine ticked
 * hunks of several into a new one, and pick one ("Continue with this option": its diff becomes a session step).
 *
 * One set is live at a time and a new one replaces it. Writes answer 409 `{ error }` while another variants or
 * handoff request runs, or while an option regenerates; a pick that clashes with the designer's edits answers 409
 * `{ ok: false, reason: "conflict", files, error }` and changes nothing. `POST /api/handoff` is the handoff area's.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import {
  DesignFindingSchema,
  EditTargetSchema,
  ElementSelectionSchema,
  FileDiffSchema,
  OpenPlanItemSchema,
  PageRouteSchema,
  ReadyContextSchema,
} from "./shapes.js";
import { AddedStepSchema, SessionNoteSchema, SessionSnapshotSchema } from "./session.js";
import { BehaviourChangeSchema } from "../history.js";
import { ChatIdSchema, NeedsApprovalSchema, ReachSchema, RunLeashSchema } from "./runs.js";
import { OptionMetricsSchema } from "../explore.js";

/** One planned option: a short name and the concrete changes it makes (core `VariantDirection`). */
export const OptionDirectionSchema = z.object({
  /** `Compact`. */
  name: z.string(),
  /** In design terms and tokens: `row height 48→36 (--space-2 padding)`. */
  changes: z.array(z.string()),
});

/** One live option as the board shows it, no absolute paths (cli `publicVariant`). */
export const OptionSchema = z.object({
  /** `blue-header-a`. */
  id: z.string(),
  letter: z.string(),
  branch: z.string(),
  /** The option's own dev server. */
  url: z.string(),
  changedFiles: z.array(z.string()),
  summary: z.string(),
  /** One plain-language line, shown before the summary. */
  headline: z.string().optional(),
  direction: OptionDirectionSchema.optional(),
  /**
   * An option made with nothing selected (#1308, OP-3): its own plan, made in its own sandbox: the screens it changes
   * (`*`: every one) and its files. It edits no file outside them.
   */
  openPlan: z.object({ screens: z.array(z.string()), files: z.array(z.string()), items: z.array(OpenPlanItemSchema) }).optional(),
  /** Retry: which attempt it is (2 = retried once). */
  attempt: z.number().optional(),
  /** More like this: the letter of the option it varies. */
  basedOn: z.string().optional(),
  /** Combine: the letters it was combined from. */
  combinedFrom: z.array(z.string()).optional(),
  /** Changed files outside the selected component's files ("also changed"). */
  outsideScope: z.array(z.string()),
  diffs: z.array(FileDiffSchema),
  /** Off-system values it added; absent when the check couldn't run. */
  findings: z.array(DesignFindingSchema).optional(),
  /** Visual only: the option changes logic, not only how it looks; a pick or hand-off flags it "Behaviour change". */
  behaviourChange: BehaviourChangeSchema.optional(),
  /** The model the agent was asked to use. */
  model: z.string().optional(),
  /** How long its agent run took. */
  elapsedMs: z.number().optional(),
  /** E15 › RN-13: the numbers to choose by, from the check pass on the option's diff. Absent when it couldn't run. */
  metrics: OptionMetricsSchema.optional(),
});

/** Whether the agent planned the set (false: the generic fallback, and `note` says why). Absent with no set. */
const SetPlanSchema = z.object({ planned: z.boolean(), note: z.string().optional() });

/** Options start from a commit, so the designer's uncommitted work is left out: how much, in plain words. */
const UncommittedShape = { uncommittedFiles: z.number().optional(), uncommittedNote: z.string().optional() };

/** The plan the designer approved (Plan first): its edited steps and the answers to its questions (core `ApprovedPlan`). */
export const ApprovedEditPlanSchema = z.object({
  steps: z.array(z.string()).min(1),
  answers: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
  /** An open run's approved plan (#1308, OP-3): the files it edits, root-relative; it edits no other. Ignored with a selection. */
  files: z.array(z.string().min(1).max(500)).max(50).optional(),
});

/** What a pick is judged on (E15 › RN-13 Option criteria): at most 12 words or phrases. */
export const OptionCriteriaSchema = z.array(z.string()).max(12);
export type OptionCriteria = z.infer<typeof OptionCriteriaSchema>;
const PickCriteriaSchema = OptionCriteriaSchema;

/**
 * The element the options change: a `selection` (the overlay's), or a ready-made `context`; or, with nothing selected
 * (#1308, OP-3), `target: { kind: "open" }`: each option is an open run in its own sandbox that picks its screens and files.
 */
const TargetShape = {
  prompt: z.string().min(1),
  selection: ElementSelectionSchema.optional(),
  context: ReadyContextSchema.optional(),
  target: EditTargetSchema.optional(),
  /** How many options, 1 to 26. Default 3. */
  n: z.number().int().min(1).max(26).optional(),
};
const hasTarget = (r: { selection?: unknown; context?: unknown; target?: { kind: string } }) =>
  r.selection !== undefined || r.context !== undefined || r.target?.kind === "open";

export const planOptionsCommand = defineCommand({
  name: "variants.plan",
  group: "variants",
  method: "POST",
  path: "/api/variants/plan",
  summary: "Plan `n` distinct directions for a prompt (one agent call), for the designer to review before the set is made.",
  request: z.object(TargetShape).refine(hasTarget, "a selection, a context, or target kind open"),
  response: z.object({ directions: z.array(OptionDirectionSchema), planned: z.boolean(), note: z.string().optional() }),
});

/**
 * ×3 with nothing selected (#1309, OP-3): each option kept as an explore draft set on `refs/inspa/explore/<session>`
 * (core `OptionSet`), so the decide strip can preview an option across the screens it changed.
 */
export const OptionSetSchema = z.object({
  name: z.string(),
  prompt: z.string(),
  createdAt: z.string(),
  criteria: z.array(z.string()).optional(),
  options: z.array(
    z.object({
      /** `A`. */
      label: z.string(),
      /** The explore draft holding its files; absent when it changed nothing to keep. */
      draft: z.string().optional(),
      /** One take per changed screen, keyed by route (`*`: a file every screen shows). */
      screens: z.array(z.object({ route: z.string(), files: z.array(z.string()) })),
      files: z.array(z.string()),
      plan: z.object({ screens: z.array(z.string()), files: z.array(z.string()) }),
      summary: z.string().optional(),
      metrics: OptionMetricsSchema.optional(),
      verdict: z.enum(["picked", "rejected", "kept"]).optional(),
      reasons: z.array(z.string()).optional(),
    }),
  ),
  decided: z
    .object({ picked: z.string().optional(), keptAll: z.boolean().optional(), why: z.string().optional(), at: z.string(), step: z.number().optional() })
    .optional(),
});
export type OptionSet = z.infer<typeof OptionSetSchema>;

/** With nothing selected (#1309): the live set's explore draft sets, or why they couldn't be kept. */
const OptionSetShape = { optionSet: OptionSetSchema.optional(), optionSetError: z.string().optional() };

export const listOptionsCommand = defineCommand({
  name: "variants.list",
  group: "variants",
  method: "GET",
  path: "/api/variants",
  summary: "The live set of options, empty when there is none.",
  request: NoRequestSchema,
  response: z.object({ variants: z.array(OptionSchema), plan: SetPlanSchema.optional(), ...UncommittedShape, ...OptionSetShape }),
});

export const createOptionsCommand = defineCommand({
  name: "variants.create",
  group: "variants",
  method: "POST",
  path: "/api/variants",
  summary: "Make a set of options, replacing the live one. With `directions`, runs those as given; with an approved `plan`, runs it N ways; else plans first.",
  request: z
    .object({
      ...TargetShape,
      /** Names the branches: `inspa/<slug>-a`. Default: from the prompt. */
      slug: z.string().optional(),
      /** The reviewed plan; `n` is then their count. */
      directions: z.array(OptionDirectionSchema).min(1).max(26).optional(),
      plan: ApprovedEditPlanSchema.optional(),
      /** What the pick will be judged on (E15 › RN-13, set in the composer before ×3): kept with the set for the pick. */
      criteria: PickCriteriaSchema.optional(),
      /** The chat this message goes to, as for `POST /api/edit`. */
      chat: ChatIdSchema.optional(),
      /**
       * CM-3e (#1009): the run's leash, kept with the set: the options' prompts follow its Visual only, and the pick
       * (`variants.continue`) is held by its rules, not the project's. Never saved to `.inspa/controls.json`.
       */
      mode: RunLeashSchema.optional(),
    })
    .refine(hasTarget, "a selection, a context, or target kind open"),
  response: z.object({ variants: z.array(OptionSchema), plan: SetPlanSchema, chat: ChatIdSchema.optional(), ...UncommittedShape, ...OptionSetShape }),
});

export const regenerateOptionCommand = defineCommand({
  name: "variants.regenerate",
  group: "variants",
  method: "POST",
  path: "/api/variants/regenerate",
  summary:
    "`retry`: rebuild one option with its direction on a new branch. `more`: keep it and replace every other option with a close variation of it. 404 with no such option.",
  request: z.object({ id: z.string().min(1), mode: z.enum(["retry", "more"]) }),
  response: z.object({
    variants: z.array(OptionSchema),
    /** Old id → new id of each replaced option. */
    replaced: z.record(z.string(), z.string()),
    /** Options that couldn't be replaced (they stay), as `<id>: <reason>`. */
    failures: z.array(z.string()),
    plan: SetPlanSchema.optional(),
    ...OptionSetShape,
  }),
});

export const cancelOptionsCommand = defineCommand({
  name: "variants.cancel",
  group: "variants",
  method: "POST",
  path: "/api/variants/cancel",
  summary: "Stop the options being made now. Their `POST /api/variants` then fails and none is kept; `cancelled` is false when none was being made.",
  request: z.object({}),
  response: z.object({ ok: z.literal(true), cancelled: z.boolean() }),
});

export const combineOptionsCommand = defineCommand({
  name: "variants.combine",
  group: "variants",
  method: "POST",
  path: "/api/variants/combine",
  summary: "One new option from the ticked hunks of two or more options; the others are untouched. 400 on too few picks or unknown hunks.",
  request: z.object({
    picks: z.array(z.object({ id: z.string(), hunks: z.array(z.string()) })),
    note: z.string().optional(),
  }),
  response: z.object({
    variants: z.array(OptionSchema),
    /** The new option's id. */
    combined: z.string(),
    plan: SetPlanSchema.optional(),
    ...OptionSetShape,
  }),
});

export const continueWithOptionCommand = defineCommand({
  name: "variants.continue",
  group: "variants",
  method: "POST",
  path: "/api/variants/continue",
  summary:
    "Continue with this option: apply its diff as a `variant` session step and remove every option. Nothing is pushed. With Visual only on and `holdForApproval`, an option that changes behaviour is held for approval instead (`needsApproval`); without it, it lands flagged. 404 no such option, 501 no sessions.",
  request: z.object({
    id: z.string().min(1),
    /** Typed on the picked tile: kept as a session note on the selected element. */
    notes: z.string().optional(),
    /** Where the designer is, for the step's before/after shots. */
    route: PageRouteSchema.optional(),
    view: z.object({ width: z.number(), height: z.number(), theme: z.string().optional() }).optional(),
    /**
     * Visual only (#239): the client can show a held answer (`needsApproval`, no `step`). Without it, an option that
     * changes behaviour lands as a flagged step, so a client that reads only `step` keeps working.
     */
    holdForApproval: z.boolean().optional(),
    /** The answer to "Only here, or everywhere?", when it was already given. */
    reach: ReachSchema.optional(),
    /**
     * Flow-level options (#258): `true` (the session's name) or a pick name keeps the options that lost as Rejected
     * explore drafts, with the pick's intent record beside them. Never in the working tree or a hand-off.
     */
    keepRejected: z.union([z.boolean(), z.string()]).optional(),
    /** Why the picked option won. */
    why: z.string().optional(),
    /** Decision memory (#686, E15 › RN-13): the criteria, replacing the ones the set was made with. */
    criteria: PickCriteriaSchema.optional(),
    /** The votes cast (the Cloud vote), by option letter, each with an optional reason. */
    votes: z
      .array(z.object({ letter: z.string().regex(/^[A-Za-z]$/), who: z.string().optional(), reason: z.string().optional() }))
      .max(100)
      .optional(),
    /** Why each losing option lost, by option letter (`{ "A": "too busy" }`). */
    rejected: z.record(z.string().regex(/^[A-Za-z]$/), z.string()).optional(),
  }),
  response: z.union([
    z.object({
      ok: z.literal(true),
      step: AddedStepSchema,
      session: SessionSnapshotSchema,
      /** The session note made from `notes`, pinned to the selected element (else the option's first changed file). */
      note: SessionNoteSchema.optional(),
    }),
    /**
     * Visual only (#239): with it on, an option that changes behaviour is held for approval (reason `behaviour`),
     * not applied: no step yet, the files are untouched and the options are removed. `runs.approve` lands it.
     */
    z.object({
      ok: z.literal(true),
      needsApproval: NeedsApprovalSchema,
      session: SessionSnapshotSchema,
      note: SessionNoteSchema.optional(),
    }),
  ]),
});

export const keepAllOptionsCommand = defineCommand({
  name: "variants.keepAll",
  group: "variants",
  method: "POST",
  path: "/api/variants/keep-all",
  summary:
    "Keep all (#1309, OP-3): with nothing selected, every option of the live set stays an explore draft set, none is picked, and the options are removed. The working tree is untouched. 404 when there is no live set made with nothing selected.",
  request: z.object({}),
  response: z.object({ ok: z.literal(true), optionSet: OptionSetSchema }),
});

export const variantsCommands = [
  planOptionsCommand,
  listOptionsCommand,
  createOptionsCommand,
  cancelOptionsCommand,
  regenerateOptionCommand,
  combineOptionsCommand,
  continueWithOptionCommand,
  keepAllOptionsCommand,
] as const;

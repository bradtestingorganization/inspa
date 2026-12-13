/**
 * Commands: handing a design to engineers. The session handoff and its design check (cli `api.ts`: one
 * `inspa/<session>` branch and draft PR from the ticked steps), the older one-option handoff of the board view, and
 * "Send to engineers" for an HTML/CSS project (`routes/static-handoff.ts`). Refusals are {@link ErrorReplySchema}:
 * 400 for a bad body or a handoff that can't be made, 409 with `files` when an unticked step is one a later step
 * builds on, 409 while an edit runs or before the session has a step.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { DecisionSchema } from "../decisions.js";

/** What a handoff made (core `HandoffResult`): the branch, the PR when `gh` opened one, else manual steps. */
export const HandoffResultSchema = z.looseObject({
  branch: z.string(),
  prUrl: z.string().nullable(),
  /** Screenshot paths (forward slashes), in `screenshotsRef`'s commit unless committed to the branch. */
  screenshots: z.array(z.string()),
  screenshotsRef: z.string().optional(),
  /** Exact steps to open the PR by hand, and why it wasn't opened. */
  manualSteps: z.string().optional(),
  manualReason: z.string().optional(),
  warning: z.string().optional(),
  /** Pushed with git when `gh` couldn't open the PR, or by a push-only hand-off: the host's "new pull request" page. */
  compareUrl: z.string().optional(),
  prTitle: z.string().optional(),
  prBody: z.string().optional(),
  /** The changes went onto this open pull request's branch. */
  addedToPr: z.string().optional(),
  /** A push-only hand-off (`push: true`) pushed the branch and opened no PR. */
  pushed: z.literal(true).optional(),
});

/** A session handoff's result (core `SessionHandoffResult`). Each `steps` entry is core's `SessionStep`. */
export const SessionHandoffResultSchema = HandoffResultSchema.extend({
  steps: z.array(z.looseObject({})),
  /** The step numbers left out, sorted. */
  excluded: z.array(z.number()),
  /** The commits the branch was built from, oldest first; the last is its tip. */
  commits: z.array(z.string()),
  /** Prototype screens promoted to real pages. */
  promoted: z.array(z.looseObject({})),
  /** The picks the hand-off contains (#686, PN-10), as its Decisions section lists them. */
  decisions: z.array(DecisionSchema).optional(),
});

/** A flow run's report for the PR body (core `FlowReportInput`). */
export const HandoffFlowReportSchema = z.looseObject({
  name: z.string(),
  summary: z.looseObject({}).optional(),
  rows: z.array(z.looseObject({ step: z.string() })),
});

export const handOffSessionCommand = defineCommand({
  name: "handoff.session",
  group: "handoff",
  method: "POST",
  path: "/api/session/handoff",
  summary: "Build one branch and draft PR (or, with push, only push the branch) from the session's ticked steps; the files and the session never change.",
  request: z.object({
    /** Unticked steps. */
    exclude: z.array(z.number().int().positive()).nullish(),
    notes: z.string().optional(),
    /** Unticked designer notes, by id. */
    excludeNotes: z.array(z.string()).optional(),
    /** One commit per step instead of one for the session. */
    commitPerStep: z.boolean().optional(),
    /** Push the branch and open no PR ("I ship code" Push); a branch with an open PR is added to. */
    push: z.boolean().optional(),
    flowReports: z.array(HandoffFlowReportSchema).nullish(),
    /** Prototype screens to promote to real pages. */
    prototypes: z.array(z.object({ slug: z.string(), file: z.string(), route: z.string() })).optional(),
  }),
  response: z.object({ handoff: SessionHandoffResultSchema, kept: z.string() }),
});

/** A token finding or a contrast failure of the design check, with `src` (`file:line`) when it is in a JSX element. */
const CheckFinding = z.looseObject({ file: z.string(), line: z.number(), src: z.string().optional() });

export const sessionHandoffCheckCommand = defineCommand({
  name: "handoff.check",
  group: "handoff",
  method: "GET",
  path: "/api/session/check",
  summary: "The design check the handoff PR body will carry, for the ticked steps (`exclude` = unticked).",
  request: z.object({
    exclude: z
      .string()
      .regex(/^[\d\s,]*$/)
      .optional(),
  }),
  response: z.object({
    check: z.union([
      z.object({
        findings: z.array(CheckFinding.extend({ kind: z.string(), value: z.string(), suggestion: z.string().optional() })),
        contrast: z
          .array(CheckFinding.extend({ foreground: z.string(), background: z.string(), ratio: z.number(), required: z.number(), large: z.boolean() }))
          .optional(),
      }),
      z.object({ error: z.string() }),
    ]),
    /** DX-15: the explore picks the ticked steps make real (takes, pick, criteria, reasons, metric); absent when none. */
    explored: z
      .array(
        z.object({
          name: z.string(),
          picked: z.string(),
          takes: z.array(z.string()),
          by: z.string().optional(),
          criteria: z.array(z.string()),
          why: z.string().optional(),
          notPicked: z.array(z.object({ option: z.string(), reasons: z.array(z.string()) })),
          metric: z.string().optional(),
        }),
      )
      .optional(),
  }),
});

export const handOffVariantCommand = defineCommand({
  name: "handoff.variant",
  group: "handoff",
  method: "POST",
  path: "/api/handoff",
  summary: "The older Pick and hand off: one live option on its own branch and PR; every other option is removed.",
  request: z.object({
    id: z.string().min(1),
    notes: z.string().optional(),
    prompt: z.string().optional(),
    /** The element for the close-up screenshots. */
    selector: z.string().optional(),
    /** The unmodified app, for the before screenshots. */
    beforeUrl: z.string().optional(),
  }),
  response: z.object({
    handoff: HandoffResultSchema,
    /** The option's branch, which stays. */
    kept: z.string(),
    uncommittedFiles: z.number().optional(),
    uncommittedNote: z.string().optional(),
  }),
});

const StaticHandoffMode = z.enum(["issue", "draft-pr"]);

export const staticHandoffStatusCommand = defineCommand({
  name: "handoff.staticStatus",
  group: "handoff",
  method: "GET",
  path: "/api/static/handoff",
  summary: "Whether this is an HTML/CSS project (Send to engineers shows only then), last time's repository and mode, and its pages.",
  request: NoRequestSchema,
  response: z.union([
    z.object({
      static: z.literal(true),
      engineersRepo: z.string().optional(),
      mode: StaticHandoffMode.optional(),
      pages: z.array(z.string()),
    }),
    z.object({ static: z.literal(false) }),
  ]),
});

export const sendStaticHandoffCommand = defineCommand({
  name: "handoff.sendStatic",
  group: "handoff",
  method: "POST",
  path: "/api/static/handoff",
  summary: "Build and commit an HTML/CSS hand-off package and tell the engineers with the designer's `gh`.",
  request: z.object({
    title: z.string().trim().min(1),
    notes: z.string().optional(),
    /** A note per page, by page path. */
    pageNotes: z.record(z.string(), z.string()).optional(),
    /** The engineers' repository, `owner/name`. */
    to: z
      .union([
        z.literal(""),
        z
          .string()
          .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/)
          .refine((v) => !v.includes("..")),
      ])
      .optional(),
    mode: StaticHandoffMode.optional(),
    /** Build and commit, but don't push or tell anyone. */
    noSend: z.boolean().optional(),
  }),
  response: z.object({
    /** The package folder, repo-relative. */
    rel: z.string(),
    commit: z.string().optional(),
    pushed: z.boolean(),
    /** The issue or PR that tells the engineers. */
    url: z.string().optional(),
    screenshotsSkipped: z.string().optional(),
  }),
});

/** Not `handoffCommands`: `@inspa/ui`'s palette has a function of that name. */
export const handoffApiCommands = [
  handOffSessionCommand,
  sessionHandoffCheckCommand,
  handOffVariantCommand,
  staticHandoffStatusCommand,
  sendStaticHandoffCommand,
] as const;

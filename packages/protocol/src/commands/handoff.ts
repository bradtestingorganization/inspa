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
  /** On GitHub, which isn't connected: nothing was pushed. */
  needsGithub: z.enum(["install", "sign-in"]).optional(),
  /** The changes went onto this open pull request's branch. */
  addedToPr: z.string().optional(),
  /** The branch is on the remote and no PR was opened. */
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
    /** Push the branch and open no PR; a branch with an open PR is added to. */
    push: z.boolean().optional(),
    /** The PR's title; default the session's name. */
    title: z.string().optional(),
    /** Open the PR as a draft; default true. */
    draft: z.boolean().optional(),
    /** Take before and after pictures; default true. */
    pictures: z.boolean().optional(),
    flowReports: z.array(HandoffFlowReportSchema).nullish(),
    /** Prototype screens to promote to real pages. */
    prototypes: z.array(z.object({ slug: z.string(), file: z.string(), route: z.string() })).optional(),
  }),
  response: z.object({ handoff: SessionHandoffResultSchema, kept: z.string() }),
});

export const HandoffStatusSchema = z.object({
  /** The branch the pull request goes into. */
  into: z.string(),
  /** `owner/name` on GitHub; null for another host or no remote. */
  repo: z.string().nullable(),
  /** Whether the project is on GitHub or another host at all: without one there is nowhere to send a pull request. */
  hosted: z.boolean(),
  /** Not hosted, and `designs.publish` can put it on GitHub: a name for it there. */
  publishAs: z.string().optional(),
  /** The session's pull request, once it has one. `changed`: the session has changed since. */
  pr: z.object({ number: z.number(), url: z.string(), open: z.boolean(), changed: z.boolean() }).optional(),
  /** The hand-off that runs, or what came of the last one while the session is as it was; else null. */
  progress: z
    .object({
      state: z.enum(["running", "done", "failed"]),
      step: z.enum(["check", "pictures", "push", "open"]),
      branch: z.string(),
      /** It is opened as a draft. */
      draft: z.boolean(),
      /** How many lines it changes, once counted. */
      lines: z.number().optional(),
      /** Absent when none were asked for. */
      pictures: z.object({ done: z.number(), total: z.number() }).optional(),
      /** Git's last line while it pushes. */
      output: z.string().optional(),
      /** Why it `failed`. */
      error: z.string().optional(),
      result: z
        .object({
          prUrl: z.string().nullable(),
          /** The branch is on the remote. */
          pushed: z.boolean(),
          /** The changes went onto the pull request that was already open. */
          added: z.boolean().optional(),
          compareUrl: z.string().optional(),
          /** Why there is no pull request, and what git or `gh` said. */
          reason: z.string().optional(),
          details: z.string().optional(),
          /** The kind of reason (core `HandoffProblem`), e.g. `no-remote`. */
          problem: z.string().optional(),
          warning: z.string().optional(),
          needsGithub: z.enum(["install", "sign-in"]).optional(),
          picturesSkipped: z.string().optional(),
          /** The first page's pictures, as addresses under `/api/session/handoff/picture/`. */
          before: z.string().optional(),
          after: z.string().optional(),
          /** The changes as a patch, when nothing was pushed. */
          patch: z.string().optional(),
        })
        .optional(),
    })
    .nullable(),
  /** GitHub's sign-in, once started: the code to type at `url`. */
  connect: z
    .object({ state: z.enum(["waiting", "connected", "failed"]), code: z.string().optional(), url: z.string().optional(), message: z.string().optional() })
    .nullable(),
});
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;

export const handoffStatusCommand = defineCommand({
  name: "handoff.status",
  group: "handoff",
  method: "GET",
  path: "/api/session/handoff",
  summary: "Where the session's pull request goes, how far the one being created is, and what came of it.",
  request: NoRequestSchema,
  response: HandoffStatusSchema,
});

export const handoffPictureCommand = defineCommand({
  name: "handoff.picture",
  group: "handoff",
  method: "GET",
  path: "/api/session/handoff/picture/:file",
  summary: "A before or after picture of the last hand-off, as `image/png`.",
  request: NoRequestSchema,
  response: z.instanceof(Uint8Array),
});

export const connectGithubCommand = defineCommand({
  name: "handoff.connect",
  group: "handoff",
  method: "POST",
  path: "/api/session/handoff/connect",
  summary: "Start signing in to GitHub; `handoff.status` has its code and whether it is done.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true) }),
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
  handoffStatusCommand,
  handoffPictureCommand,
  connectGithubCommand,
  handOffVariantCommand,
  staticHandoffStatusCommand,
  sendStaticHandoffCommand,
] as const;

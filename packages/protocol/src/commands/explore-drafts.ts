/**
 * Commands: explore drafts (cli `explore-drafts-api.ts` over core `explore-drafts.ts`, #656; master doc › E15 ›
 * FR-19). Loose work kept on `refs/inspa/explore/<session>`, never in the working tree, the session branch or a
 * hand-off until Make it real, which is one session step.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false`, a plain sentence with no git words and a `reason`: 400
 * `invalid-request`, 404 `not-found`, 409 `taken` or `busy`, 422 `no-history`, 405 for another method, 500
 * `explore-failed`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { ExploreDraftIdSchema, ExploreDraftRecordSchema, ExploreParentSchema, FidelitySchema } from "../explore.js";
import { defineCommand, NoRequestSchema } from "./command.js";

/** Cli `MAX_EXPLORE_FILES`, `MAX_EXPLORE_FILE`. */
const MAX_EXPLORE_FILES = 100;
const MAX_EXPLORE_FILE = 1_000_000;

export const listExploreDraftsCommand = defineCommand({
  name: "canvas.exploreDrafts",
  group: "canvas",
  method: "GET",
  path: "/api/explore-drafts",
  summary:
    "The design's explore drafts, oldest first: loose work that is not in the code until Make it real. With ?sessions=all, every session's, each tagged with its session, the most recently changed session first (DX-12).",
  request: NoRequestSchema,
  response: z.object({
    /** With `?sessions=all`: the current session, so the canvas can tell its own sets from earlier ones (DX-12). */
    session: z.string().min(1).optional(),
    /** With `?sessions=all` each record names the session whose explore ref keeps it. */
    drafts: z.array(ExploreDraftRecordSchema.extend({ session: z.string().min(1).optional() })),
  }),
});

export const createExploreDraftCommand = defineCommand({
  name: "canvas.newExploreDraft",
  group: "canvas",
  method: "POST",
  path: "/api/explore-drafts",
  summary: "Keep new loose work as an explore draft (lo-fi unless told). Nothing in the project changes.",
  request: z.object({
    name: ExploreDraftIdSchema.optional(),
    parent: ExploreParentSchema.nullable().optional(),
    intent: z.object({ asked: z.string().min(1).max(2000), by: z.string().max(200).optional(), references: z.array(z.string()).max(50).optional() }),
    fidelity: FidelitySchema.optional(),
    /** Draft-relative path → text (`A.tsx`), as if the draft lived in `inspa/drafts/<id>/`. */
    files: z.record(z.string(), z.string().max(MAX_EXPLORE_FILE)).refine((f) => {
      const n = Object.keys(f).length;
      return n >= 1 && n <= MAX_EXPLORE_FILES;
    }),
  }),
  response: z.object({ ok: z.literal(true), draft: ExploreDraftRecordSchema }),
});

export const readExploreDraftCommand = defineCommand({
  name: "canvas.exploreDraft",
  group: "canvas",
  method: "GET",
  path: "/api/explore-drafts/:id",
  summary: "One explore draft's record and files.",
  request: NoRequestSchema,
  response: z.object({ draft: ExploreDraftRecordSchema, files: z.record(z.string(), z.string()) }),
});

export const deleteExploreDraftCommand = defineCommand({
  name: "canvas.deleteExploreDraft",
  group: "canvas",
  method: "DELETE",
  path: "/api/explore-drafts/:id",
  summary: "Throw an explore draft away, in one change. Restore brings it back. The working tree and every branch stay as they are.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), id: ExploreDraftIdSchema, ids: z.array(ExploreDraftIdSchema) }),
});

export const deleteExploreSetCommand = defineCommand({
  name: "canvas.deleteExploreSet",
  group: "canvas",
  method: "DELETE",
  path: "/api/explore-drafts",
  summary:
    "Throw a whole explore set away in one change (DX-6): the takes of one ask (`<set>-a`, `<set>-b` ...) and the options that lost pick `<set>`. A pick's reasons and metrics stay in Decisions. Restore several brings it back.",
  /** The query string: `?set=<name>`. */
  request: z.object({ set: ExploreDraftIdSchema }),
  response: z.object({ ok: z.literal(true), set: ExploreDraftIdSchema, ids: z.array(ExploreDraftIdSchema).min(1) }),
});

export const restoreExploreDraftsCommand = defineCommand({
  name: "canvas.restoreExploreDrafts",
  group: "canvas",
  method: "POST",
  path: "/api/explore-drafts/_restore",
  summary: "Undo throwing several explore drafts away, in one change: each comes back with the same id and files.",
  request: z.object({ ids: z.array(ExploreDraftIdSchema).min(1).max(MAX_EXPLORE_FILES) }),
  response: z.object({ ok: z.literal(true), drafts: z.array(ExploreDraftRecordSchema) }),
});

export const restoreExploreDraftCommand = defineCommand({
  name: "canvas.restoreExploreDraft",
  group: "canvas",
  method: "POST",
  path: "/api/explore-drafts/:id/restore",
  summary: "Bring back an explore draft that was thrown away.",
  request: NoRequestSchema,
  response: z.object({ ok: z.literal(true), draft: ExploreDraftRecordSchema }),
});

export const makeExploreDraftRealCommand = defineCommand({
  name: "canvas.makeExploreDraftReal",
  group: "canvas",
  method: "POST",
  path: "/api/explore-drafts/:id/make-real",
  summary:
    "Make it real: move one explore draft into the project as a draft with its intent (the default), or one take onto a page, as one step History can undo. The others stay.",
  request: z
    .union([
      z.object({ to: z.literal("draft").optional(), name: ExploreDraftIdSchema.optional() }),
      z.object({
        to: z.literal("route"),
        take: z
          .string()
          .regex(/^[A-Z]$/)
          .optional(),
        file: z.string().min(1).optional(),
        route: z.string().min(1).optional(),
      }),
    ])
    .optional(),
  response: z.object({
    ok: z.literal(true),
    made: z.object({
      id: ExploreDraftIdSchema,
      to: z.enum(["draft", "route"]),
      name: ExploreDraftIdSchema.optional(),
      page: z.object({ file: z.string(), route: z.string() }).optional(),
      /** Root-relative files the step wrote. */
      files: z.array(z.string()),
      /** The step's number in History. */
      step: z.number().int(),
      /** False when the step landed but the explore draft is still listed. */
      cleared: z.boolean(),
      /**
       * Off-token values (DX-10): `snapped` moved onto a token (a colour within ΔE 2, a length within 2 px), `left`
       * kept as written because no token is that close. Files are relative to the draft.
       */
      offToken: z
        .object({
          snapped: z.array(
            z.object({ file: z.string(), line: z.number().int(), kind: z.string(), value: z.string(), token: z.string(), distance: z.number() }),
          ),
          left: z.array(
            z.object({ file: z.string(), line: z.number().int(), kind: z.string(), value: z.string(), suggestion: z.string().optional() }).passthrough(),
          ),
        })
        .optional(),
    }),
  }),
});

export const pickExploreDraftCommand = defineCommand({
  name: "canvas.pickExploreDraft",
  group: "canvas",
  method: "POST",
  path: "/api/explore-drafts/:id/pick",
  summary:
    "Pick one explore draft over the others, with a reason. The others stay as explore drafts marked Rejected with their reasons; the pick's record lists every take.",
  request: z.object({
    losers: z.array(ExploreDraftIdSchema).max(MAX_EXPLORE_FILES),
    /** The pick's name; the winner's without its take letter (`plans-b` → `plans`) when left out. */
    name: ExploreDraftIdSchema.optional(),
    why: z.string().max(500).optional(),
    reasons: z.record(z.string(), z.array(z.string().max(300)).max(20)).optional(),
    by: z.string().max(200).optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    winner: ExploreDraftRecordSchema,
    rejected: z.array(ExploreDraftRecordSchema),
    /** The pick's intent record (core `IntentRecord`), kept beside the explore drafts. */
    intent: z.object({
      draft: z.string(),
      status: z.string().optional(),
      asked: z.string().optional(),
      takes: z.array(z.object({ letter: z.string().regex(/^[A-Z]$/), summary: z.string(), shot: z.string().optional(), note: z.string().optional() })),
    }),
  }),
});

/** The explore draft commands, for `COMMANDS`. */
export const exploreDraftsCommands = [
  listExploreDraftsCommand,
  createExploreDraftCommand,
  readExploreDraftCommand,
  deleteExploreDraftCommand,
  deleteExploreSetCommand,
  restoreExploreDraftCommand,
  restoreExploreDraftsCommand,
  pickExploreDraftCommand,
  makeExploreDraftRealCommand,
];

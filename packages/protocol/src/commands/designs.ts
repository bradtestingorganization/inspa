/**
 * Commands: designs (cli `designs-api.ts` over core `session/designs.ts`). A design is a session with its own git
 * worktree, branch and dev server; the original app is the user's folder, which Inspa writes to only when it is asked to put a design in it.
 *
 * `POST /api/designs/open` decides what every other route answers for: from then on `/api/…` and the event socket are
 * the open design's own (the socket is closed, so the client connects again). While `original` is open, the first request
 * that changes the project makes a new design and is answered by it; the answer's `X-Inspa-Design` header has its slug,
 * and `GET /api/designs` its address. In a project Inspa started (`original.direct`) there is nothing to protect yet: its
 * changes go into the project itself. Undo and hand-off are refused there (409 `original`). Before anything was opened,
 * the routes work on the user's folder as they always did.
 *
 * Refusals are {@link ErrorReplySchema}: 404 `no-design`, 409 `no-git`, `no-commits`, `no-base`, `busy`, `conflict` (with
 * `files`; nothing was changed) or `original`, 500 `failed`, 502 `not-started`.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";
import { PngImageSchema } from "./shapes.js";

/** The user's folder, wherever a slug is asked for. No design gets this slug. */
export const ORIGINAL_APP = "original";

/**
 * The project's library, to open: the design its changes are in, or the original app until there are any. The first
 * change in a tab that has it open makes that design. No design has this slug.
 */
export const LIBRARY = "@library";

/** Says which of Inspa's tabs a request comes from: each has its own design open. */
export const TAB_HEADER = "x-inspa-tab";

const Slug = z.string().min(1).max(100);
const Name = z.string().trim().min(1).max(120);
const Page = z.string().startsWith("/").max(500);

export const DesignSchema = z.object({
  slug: Slug,
  name: z.string(),
  branch: z.string(),
  /** The branch it started from, which its pull request targets. */
  baseRef: z.string(),
  /** How many changes it has. */
  changes: z.number().int().min(0),
  /** The pages they were made on. */
  changedPages: z.array(z.string()),
  /** The pages picked for it; none: every page. */
  pages: z.array(z.string()).optional(),
  /** Prototypes in it that its base does not have. */
  prototypes: z.number().int().min(0),
  status: z.enum(["draft", "in-review", "approved", "shipped", "closed", "handed-off"]),
  pr: z.object({ number: z.number(), url: z.string().optional(), title: z.string().optional(), draft: z.boolean().optional() }).optional(),
  /** When it was made (ISO). */
  created: z.string(),
  /** When it was last opened or changed (ISO). */
  lastUsed: z.string(),
  /** Its app's address, while its dev server runs. */
  url: z.string().optional(),
  /** All of its changes are in the original app's files now, put there from Inspa. */
  inApp: z.boolean().optional(),
});

const DesignReply = z.object({ ok: z.literal(true), design: DesignSchema });
const OneDesign = z.object({ slug: Slug });

export const listDesignsCommand = defineCommand({
  name: "designs.list",
  group: "designs",
  method: "GET",
  path: "/api/designs",
  summary: "The designs, last used first, the original app, and which one is open.",
  request: NoRequestSchema,
  response: z.object({
    /** What the routes answer for: a slug, `original`, or null before anything was opened. */
    open: z.string().nullable(),
    designs: z.array(DesignSchema),
    /** The design the library's changes are in; `designs` leaves it out unless it is the open one. */
    library: DesignSchema.optional(),
    original: z.object({
      url: z.string(),
      /** The branch checked out in the user's folder; null without git. */
      baseRef: z.string().nullable(),
      /** Files with work that is not committed, so it is in no design. */
      uncommitted: z.array(z.string()),
      /** Changes go straight into it, with their own history: a project Inspa started, only on this computer. */
      direct: z.boolean().optional(),
    }),
    /** Why this project can't have designs. */
    unavailable: z.object({ reason: z.enum(["no-git", "no-commits"]), error: z.string() }).optional(),
  }),
});

export const createDesignCommand = defineCommand({
  name: "designs.create",
  group: "designs",
  method: "POST",
  path: "/api/designs",
  summary: "Make a design from the original app's last commit, or as a copy of the design `from` with its changes. It is not opened.",
  request: z.object({ name: Name, from: Slug.optional(), pages: z.array(Page).max(500).optional() }),
  response: DesignReply,
});

export const openDesignCommand = defineCommand({
  name: "designs.open",
  group: "designs",
  method: "POST",
  path: "/api/designs/open",
  summary: "Start a design (or `original`) and point every other route at it, for the tab that asks. Answers once its app serves.",
  /** `ifNone`: only when nothing is open yet; the answer says what is. */
  request: OneDesign.extend({
    ifNone: z.boolean().optional(),
    /** The tab it opens in, when that is not the one that asks. */
    tab: z
      .string()
      .regex(/^[\w-]{1,64}$/)
      .optional(),
  }),
  response: z.object({ ok: z.literal(true), open: z.string(), url: z.string() }),
});

export const startDesignCommand = defineCommand({
  name: "designs.start",
  group: "designs",
  method: "POST",
  path: "/api/designs/start",
  summary: "Start a design's app next to the open one, for Compare, and answer its address.",
  request: OneDesign,
  response: z.object({ ok: z.literal(true), url: z.string() }),
});

export const renameDesignCommand = defineCommand({
  name: "designs.rename",
  group: "designs",
  method: "POST",
  path: "/api/designs/rename",
  summary: "Rename a design. Its slug and branch stay.",
  request: z.object({ slug: Slug, name: Name }),
  response: DesignReply,
});

export const deleteDesignCommand = defineCommand({
  name: "designs.delete",
  group: "designs",
  method: "POST",
  path: "/api/designs/delete",
  summary:
    "Stop a design and delete its files, branch and history, not its pull request. 409 `busy` while an edit runs, unless `stop`: that is stopped first. The original app opens if it was open.",
  request: OneDesign.extend({ stop: z.boolean().optional() }),
  response: z.object({ ok: z.literal(true), open: z.string().nullable() }),
});

export const designUpdatesCommand = defineCommand({
  name: "designs.updates",
  group: "designs",
  method: "GET",
  path: "/api/designs/updates",
  summary: "How many commits its base branch has that a design does not, and which of its pages they touch.",
  request: OneDesign,
  response: z.object({
    baseRef: z.string(),
    commits: z.number().int().min(0),
    /** The design's pages whose files the commits changed; none: they don't touch your pages. */
    pages: z.array(z.string()),
    /** Files both the commits and the design changed. */
    files: z.array(z.string()),
  }),
});

export const updateDesignCommand = defineCommand({
  name: "designs.update",
  group: "designs",
  method: "POST",
  path: "/api/designs/update",
  summary: "Bring the base branch's new commits into a design. 409 `conflict` with `files`, and nothing changed, when both changed the same lines.",
  request: OneDesign,
  response: z.object({ ok: z.literal(true), files: z.array(z.string()) }),
});

const DesignSide = z.object({ steps: z.array(z.number().int()), text: z.string() });

export const compareDesignsCommand = defineCommand({
  name: "designs.compare",
  group: "designs",
  method: "GET",
  path: "/api/designs/compare",
  summary: "What two designs (or `original`) changed differently, per page. A side that is left out is as it was.",
  request: z.object({ a: Slug, b: Slug }),
  response: z.object({
    pages: z.array(
      z.object({
        /** Null: changes made on no page. */
        page: z.string().nullable(),
        differences: z.array(z.object({ what: z.string(), src: z.string().optional(), a: DesignSide.optional(), b: DesignSide.optional() })),
      }),
    ),
  }),
});

export const copyDesignChangeCommand = defineCommand({
  name: "designs.copy",
  group: "designs",
  method: "POST",
  path: "/api/designs/copy",
  summary: "Copy a change of one design into another, as one step of it. 409 `conflict`, and nothing changed, when both changed the same lines.",
  request: z.object({
    from: Slug,
    to: Slug,
    /** The steps of `from` that made it. */
    steps: z.array(z.number().int().min(1)).min(1).max(200),
    /** The steps of `to` it takes the place of. */
    over: z.array(z.number().int().min(1)).max(200).default([]),
  }),
  response: z.object({ ok: z.literal(true) }),
});

/** Which lines go in where the person's file and the design changed the same ones. */
const PutInPick = z.enum(["mine", "design"]);

export const planPutInCommand = defineCommand({
  name: "designs.planPutIn",
  group: "designs",
  method: "GET",
  path: "/api/designs/put-in",
  summary: "What putting a design in the original app's files would do to each file. Nothing is changed.",
  request: OneDesign,
  response: z.object({
    /** The original app's folder. */
    folder: z.string(),
    files: z.array(
      z.object({
        file: z.string(),
        change: z.enum(["added", "changed", "deleted"]),
        /** It has other changes of the person's own, and keeps them. */
        merged: z.literal(true).optional(),
        /** It needs a pick: both changed the same `lines`, or the pick is about the whole file. */
        clash: z.enum(["lines", "both-added", "deleted-here", "deleted-in-design", "whole"]).optional(),
      }),
    ),
    /** The last time it was put in, while any of that is still there. */
    last: z.object({ at: z.string(), files: z.array(z.string()) }).optional(),
  }),
});

export const putInCommand = defineCommand({
  name: "designs.putIn",
  group: "designs",
  method: "POST",
  path: "/api/designs/put-in",
  summary:
    "Write a design's changes into the original app's files, next to work that is there. Nothing is committed. 409 `conflict` with `files`, and nothing changed, while a clash has no pick.",
  request: OneDesign.extend({ picks: z.record(z.string(), PutInPick).default({}) }),
  response: z.object({
    ok: z.literal(true),
    files: z.array(z.string()),
    /** Why the packages it needs were not installed. */
    notInstalled: z.string().optional(),
  }),
});

export const takeOutCommand = defineCommand({
  name: "designs.takeOut",
  group: "designs",
  method: "POST",
  path: "/api/designs/take-out",
  summary:
    "Undo the last time a design was put in; what the person changed since stays. 409 `conflict` with `files`, and nothing changed, when that is on the same lines.",
  request: OneDesign,
  response: z.object({ ok: z.literal(true), files: z.array(z.string()), notInstalled: z.string().optional() }),
});

export const publishProjectCommand = defineCommand({
  name: "designs.publish",
  group: "designs",
  method: "POST",
  path: "/api/designs/publish",
  summary:
    "Make a GitHub repository for a project that has none, and push the project to it. In a project Inspa started, everything made so far is committed first. With `needsGithub`, `secrets` or `problem`, nothing was sent and nothing changed.",
  request: z.object({
    /** `name` on the person's own account, or `organization/name`. */
    name: z
      .string()
      .regex(/^([A-Za-z0-9][A-Za-z0-9_-]*\/)?[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/, "Use letters, numbers, dashes and dots in the name.")
      .refine((v) => !/(^|\/)\.{1,2}$|\.git$/i.test(v), "Choose another name."),
    /** Only the people it is shared with can see it. */
    private: z.boolean(),
    /** Send it although something in it looks like a password or a key. */
    anyway: z.boolean().optional(),
  }),
  response: z.object({
    ok: z.literal(true),
    /** The repository's page, once the project is in it. */
    url: z.string().optional(),
    /** GitHub isn't connected on this computer. */
    needsGithub: z.enum(["install", "sign-in"]).optional(),
    /** Files that look like they hold a password or a key. */
    secrets: z.array(z.string()).optional(),
    /** Why it didn't work, in words. */
    problem: z.string().optional(),
  }),
});

export const designShotCommand = defineCommand({
  name: "designs.shot",
  group: "designs",
  method: "GET",
  path: "/api/designs/shot",
  summary: "A picture of a design's page, for the designs menu: taken while its app runs, then the last one kept. 404 `no-shot` when there is none.",
  request: OneDesign.extend({ route: Page.optional() }),
  response: PngImageSchema,
});

export type Design = z.infer<typeof DesignSchema>;
export type DesignsList = z.infer<typeof listDesignsCommand.response>;
export type DesignUpdates = z.infer<typeof designUpdatesCommand.response>;
export type DesignComparison = z.infer<typeof compareDesignsCommand.response>;
export type PutInPlan = z.infer<typeof planPutInCommand.response>;
export type PublishReply = z.infer<typeof publishProjectCommand.response>;
export type PutInPicks = z.input<typeof putInCommand.request>["picks"];

/** The designs commands, for `COMMANDS`. */
export const designsCommands = [
  listDesignsCommand,
  createDesignCommand,
  openDesignCommand,
  startDesignCommand,
  renameDesignCommand,
  deleteDesignCommand,
  designUpdatesCommand,
  updateDesignCommand,
  compareDesignsCommand,
  copyDesignChangeCommand,
  planPutInCommand,
  putInCommand,
  takeOutCommand,
  publishProjectCommand,
  designShotCommand,
];

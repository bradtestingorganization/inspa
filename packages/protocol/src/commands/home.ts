/**
 * Commands: Home folders and context (cli `home-api.ts` over `home-folders.ts` and `context-store.ts`, #595; master
 * doc › C02 Home, Decisions › Context).
 *
 * - `/api/home/folders`: a person's own folders of designs and drafts, per computer. GET lists them with counts;
 *   POST creates one; PATCH renames one or files an item; DELETE removes one (its items go back to Unfiled).
 * - `/api/home/drafts`: the drafts on this computer (#1182). GET lists them and Recently thrown away; PATCH renames
 *   one or restores one; POST duplicates one; DELETE throws one away for 30 days (#1258).
 * - `/api/home/recents`: the launcher's recent projects (its `recents.json`, #1296), read-only, for the project
 *   popover's Switch to (SH-9) and Home's Projects. The launcher records every open; this route never writes.
 * - `/api/context`: context of the open project, or of a draft with `draft`. GET lists it; POST adds a file, link,
 *   transcript or doc; DELETE removes one by name. Context never belongs to a folder: a `folder` field is refused.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false` and a plain-sentence `reason`: 400 `invalid-request`,
 * 404 `not-found`, 413 `too-large`, 422 `secret` or `context-on-folder`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

export const HomeItemSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("design"),
      project: z.string().min(1).max(4096),
      design: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      kind: z.literal("draft"),
      project: z.string().min(1).max(4096),
      draft: z.string().min(1).max(4096),
    })
    .strict(),
]);

const FolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  count: z.number().int().min(0),
});

const FolderListingSchema = z.object({
  folders: z.array(FolderSchema),
  items: z.record(z.string(), z.array(HomeItemSchema)),
  unfiled: z.array(HomeItemSchema),
});

const FolderNameSchema = z.string().min(1).max(80);

export const listHomeFoldersCommand = defineCommand({
  name: "project.listHomeFolders",
  group: "project",
  method: "GET",
  path: "/api/home/folders",
  summary: "Home's folders of designs and drafts on this computer, with their counts and items.",
  request: NoRequestSchema,
  response: FolderListingSchema,
});

export const createHomeFolderCommand = defineCommand({
  name: "project.createHomeFolder",
  group: "project",
  method: "POST",
  path: "/api/home/folders",
  summary: "Make a Home folder. Folders only group things; they hold no context.",
  request: z.object({ name: FolderNameSchema }).strict(),
  response: z.object({ ok: z.literal(true), folder: FolderSchema }),
});

export const updateHomeFolderCommand = defineCommand({
  name: "project.updateHomeFolder",
  group: "project",
  method: "PATCH",
  path: "/api/home/folders",
  summary: "Rename a Home folder (`id`, `name`), or file a design or draft into one (`item`, `folder`; `folder: null` is Unfiled). Never changes code.",
  request: z.union([
    z.object({ id: z.string().min(1), name: FolderNameSchema }).strict(),
    z.object({ item: HomeItemSchema, folder: z.string().min(1).nullable() }).strict(),
  ]),
  response: FolderListingSchema.extend({ ok: z.literal(true) }),
});

export const deleteHomeFolderCommand = defineCommand({
  name: "project.deleteHomeFolder",
  group: "project",
  method: "DELETE",
  path: "/api/home/folders",
  summary: "Delete a Home folder (`?id=`); its designs and drafts go back to Unfiled and are not touched.",
  request: z.object({ id: z.string().min(1) }),
  response: FolderListingSchema.extend({ ok: z.literal(true) }),
});

const ContextKindSchema = z.enum(["file", "link", "transcript", "doc"]);
/**
 * One piece of context. `excerpt` (#1242): for a transcript or doc, the first 2 KB of its text, so Home's search can
 * find context without a call per key; never sent for an uploaded file or a link. `note`: a link whose page couldn't
 * be read (#1216): the one plain sentence Home shows.
 */
const ContextEntrySchema = z.object({
  name: z.string(),
  kind: ContextKindSchema,
  title: z.string(),
  size: z.number().int().min(0),
  excerpt: z.string().max(2048).optional(),
  note: z.string().optional(),
});

/**
 * A draft id from `/api/home/drafts` (its folder name under the projects folder, #1182): the draft whose own context
 * this is. The route refuses an id that is not in the listing, so a path can't escape.
 */
const DraftNameSchema = z.string().min(1).max(255);

/** One draft on Home (#1182): a folder under the projects folder with no repo. */
const HomeDraftSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  lastOpened: z.string(),
  frames: z.number().int().min(0),
  context: z.number().int().min(0),
  /** Its context, with excerpts for search (#1242; at most 50, by name). */
  contextEntries: z.array(ContextEntrySchema).max(50).optional(),
});

/** A draft in Recently thrown away (#1258): restorable until `expiresAt` (30 days after it was thrown away). */
const ThrownAwayDraftSchema = HomeDraftSchema.extend({
  thrownAwayAt: z.string(),
  expiresAt: z.string(),
});

/** Home's drafts: the live ones, and Recently thrown away. */
const HomeDraftsListingSchema = z.object({
  drafts: z.array(HomeDraftSchema),
  thrownAway: z.array(ThrownAwayDraftSchema),
});

/** A draft's name on Home (#1258): what a person types, at most 80 characters. */
const DraftTitleSchema = z.string().trim().min(1).max(80);

export const listHomeDraftsCommand = defineCommand({
  name: "project.listHomeDrafts",
  group: "project",
  method: "GET",
  path: "/api/home/drafts",
  summary:
    "Every draft on this computer (no-repo folders under the projects folder), with frames, last opened and context count, and Recently thrown away (30 days).",
  request: NoRequestSchema,
  response: HomeDraftsListingSchema,
});

export const updateHomeDraftCommand = defineCommand({
  name: "project.updateHomeDraft",
  group: "project",
  method: "PATCH",
  path: "/api/home/drafts",
  summary: "Rename a draft (`id`, `name`), or bring one back from Recently thrown away (`id`, `restore: true`). Only the draft changes.",
  request: z.union([z.object({ id: DraftNameSchema, name: DraftTitleSchema }).strict(), z.object({ id: DraftNameSchema, restore: z.literal(true) }).strict()]),
  response: HomeDraftsListingSchema.extend({ ok: z.literal(true) }),
});

export const duplicateHomeDraftCommand = defineCommand({
  name: "project.duplicateHomeDraft",
  group: "project",
  method: "POST",
  path: "/api/home/drafts",
  summary: 'Duplicate a draft: a copy named "<name> copy" with its drawing, intent and context, filed in the same Home folder.',
  request: z.object({ id: DraftNameSchema }).strict(),
  response: HomeDraftsListingSchema.extend({
    ok: z.literal(true),
    draft: HomeDraftSchema,
  }),
});

export const throwAwayHomeDraftCommand = defineCommand({
  name: "project.throwAwayHomeDraft",
  group: "project",
  method: "DELETE",
  path: "/api/home/drafts",
  summary: "Throw a draft away (`?id=`): it waits in Recently thrown away for 30 days, restorable, then it is removed. Never touches a project's code.",
  request: z.object({ id: DraftNameSchema }),
  response: HomeDraftsListingSchema.extend({ ok: z.literal(true) }),
});

/**
 * One of the launcher's recent projects as the project daemon serves it (#1296): the folder, its name, what the app is
 * (the launcher's gate: vite, next, html, ...), the last open, and `missing` when the folder is no longer there.
 */
const HomeRecentProjectSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  framework: z.string(),
  lastOpened: z.string(),
  missing: z.boolean(),
});

export const listHomeRecentsCommand = defineCommand({
  name: "project.listHomeRecents",
  group: "project",
  method: "GET",
  path: "/api/home/recents",
  summary:
    "The launcher's recent projects on this computer, newest first, for Switch to and Home's Projects. `missing`: the folder is gone. Read-only: the launcher records opens.",
  request: NoRequestSchema,
  response: z.object({ projects: z.array(HomeRecentProjectSchema) }),
});

export const listContextCommand = defineCommand({
  name: "project.listContext",
  group: "project",
  method: "GET",
  path: "/api/context",
  summary: "The open project's context (inspa/context/), or a draft's own with `?draft=`. `count` is Home's Context · N.",
  request: z.object({ draft: DraftNameSchema.optional() }),
  response: z.object({
    entries: z.array(ContextEntrySchema),
    count: z.number().int().min(0),
  }),
});

export const addContextCommand = defineCommand({
  name: "project.addContext",
  group: "project",
  method: "POST",
  path: "/api/context",
  summary: "Add context to the project (or a draft): a link, a pasted transcript or doc, or an uploaded file (base64). Credential-shaped text is refused.",
  request: z
    .object({
      draft: DraftNameSchema.optional(),
      kind: ContextKindSchema,
      name: z.string().min(1).max(200),
      url: z.string().max(4096).optional(),
      content: z.string().optional(),
      /** For `kind: "file"`: the bytes, base64. */
      contentBase64: z.string().optional(),
    })
    .strict(),
  response: z.object({
    ok: z.literal(true),
    entry: ContextEntrySchema,
    count: z.number().int().min(0),
  }),
});

export const removeContextCommand = defineCommand({
  name: "project.removeContext",
  group: "project",
  method: "DELETE",
  path: "/api/context",
  summary: "Remove one piece of context by its name (`?name=`, and `?draft=` for a draft's own).",
  request: z.object({
    name: z.string().min(1),
    draft: DraftNameSchema.optional(),
  }),
  response: z.object({ ok: z.literal(true), count: z.number().int().min(0) }),
});

/** The Home folder and context commands, for `COMMANDS`. */
export const homeCommands = [
  listHomeFoldersCommand,
  listHomeDraftsCommand,
  updateHomeDraftCommand,
  duplicateHomeDraftCommand,
  throwAwayHomeDraftCommand,
  listHomeRecentsCommand,
  createHomeFolderCommand,
  updateHomeFolderCommand,
  deleteHomeFolderCommand,
  listContextCommand,
  addContextCommand,
  removeContextCommand,
];

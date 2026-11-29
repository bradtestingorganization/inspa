/**
 * Commands: Home folders and context (cli `home-api.ts` over `home-folders.ts` and `context-store.ts`, #595; master
 * doc › C02 Home, Decisions › Context).
 *
 * - `/api/home/folders`: a person's own folders of designs and drafts, per computer. GET lists them with counts;
 *   POST creates one; PATCH renames one or files an item; DELETE removes one (its items go back to Unfiled).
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
  z.object({ kind: z.literal("design"), project: z.string().min(1).max(4096), design: z.string().min(1).max(4096) }).strict(),
  z.object({ kind: z.literal("draft"), project: z.string().min(1).max(4096), draft: z.string().min(1).max(4096) }).strict(),
]);

const FolderSchema = z.object({ id: z.string(), name: z.string(), createdAt: z.string(), count: z.number().int().min(0) });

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
const ContextEntrySchema = z.object({ name: z.string(), kind: ContextKindSchema, title: z.string(), size: z.number().int().min(0) });

/** A draft folder name (core `isDraftName`): the draft whose own context this is. */
const DraftNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const listContextCommand = defineCommand({
  name: "project.listContext",
  group: "project",
  method: "GET",
  path: "/api/context",
  summary: "The open project's context (inspa/context/), or a draft's own with `?draft=`. `count` is Home's Context · N.",
  request: z.object({ draft: DraftNameSchema.optional() }),
  response: z.object({ entries: z.array(ContextEntrySchema), count: z.number().int().min(0) }),
});

export const addContextCommand = defineCommand({
  name: "project.addContext",
  group: "project",
  method: "POST",
  path: "/api/context",
  summary:
    "Add context to the project (or a draft): a link, a pasted transcript or doc, or an uploaded file (base64). Credential-shaped text is refused.",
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
  response: z.object({ ok: z.literal(true), entry: ContextEntrySchema, count: z.number().int().min(0) }),
});

export const removeContextCommand = defineCommand({
  name: "project.removeContext",
  group: "project",
  method: "DELETE",
  path: "/api/context",
  summary: "Remove one piece of context by its name (`?name=`, and `?draft=` for a draft's own).",
  request: z.object({ name: z.string().min(1), draft: DraftNameSchema.optional() }),
  response: z.object({ ok: z.literal(true), count: z.number().int().min(0) }),
});

/** The Home folder and context commands, for `COMMANDS`. */
export const homeCommands = [
  listHomeFoldersCommand,
  createHomeFolderCommand,
  updateHomeFolderCommand,
  deleteHomeFolderCommand,
  listContextCommand,
  addContextCommand,
  removeContextCommand,
];

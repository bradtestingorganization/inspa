/**
 * Commands: the projects to switch to, and context (cli `home-api.ts` over `context-store.ts`, #595; master doc ›
 * Decisions › Context).
 *
 * - `/api/home/recents`: the launcher's recent projects (its `recents.json`, #1296), read-only, for the project
 *   popover's Switch to (SH-9). The launcher records every open; this route never writes.
 * - `/api/context`: context of the open project, or of a draft with `draft`. GET lists it; POST adds a file, link,
 *   transcript or doc; DELETE removes one by name.
 *
 * Refusals are {@link ErrorReplySchema} with `ok: false` and a plain-sentence `reason`: 400 `invalid-request`,
 * 404 `not-found`, 413 `too-large`, 422 `secret`.
 *
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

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
 * A draft: its folder's name under the projects folder (#1182). The route refuses a name that is no draft, so a path
 * can't escape.
 */
const DraftNameSchema = z.string().min(1).max(255);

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
    "The launcher's recent projects on this computer, newest first, for Switch to. `missing`: the folder is gone. Read-only: the launcher records opens.",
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
  listHomeRecentsCommand,
  listContextCommand,
  addContextCommand,
  removeContextCommand,
];

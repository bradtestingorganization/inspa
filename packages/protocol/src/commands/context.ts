/**
 * Commands: context, what the agent should know while it builds (cli `context-api.ts`; where it is kept: core
 * `context-files.ts`). `in` says whose it is: the open design's own, the whole project's, or `code`: files a team
 * committed in `inspa/context/`, which are only read.
 *
 * Refusals are {@link ErrorReplySchema} with a plain sentence in `error` and why in `reason`: 400 `invalid-request`,
 * 401 `signed-out`, 404 `not-found`, 409 `no-design`, 413 `too-large`, 422 `secret`, 502 `cloud`.
 *
 * On Home the same commands are under `/api/launcher/context`, with the project's folder as `?path=`. There is no design
 * there, and no chats to save.
 */
import { z } from "zod";
import { ChatIdSchema } from "./runs.js";
import { type Command, defineCommand, NoRequestSchema } from "./command.js";

const PlaceSchema = z.enum(["design", "project"]);
/** Left out: the open design, or the project when none is open. */
const ForSchema = PlaceSchema.optional();
const NameSchema = z.string().min(1).max(300);

export const ContextEntrySchema = z.object({
  /** Its file's name in its folder. */
  name: z.string(),
  kind: z.enum(["link", "transcript", "doc", "chat", "picture", "video", "audio", "file"]),
  title: z.string(),
  in: z.enum(["design", "project", "code"]),
  size: z.number().int().min(0),
  /** A link's address. */
  url: z.string().optional(),
  /** What the person should know: a link whose page couldn't be read, a video the agent can't see. */
  note: z.string().optional(),
});

/** Largest file, and largest video or recording. */
export const MAX_CONTEXT_FILE_MB = 25;
export const MAX_CONTEXT_MEDIA_MB = 200;
/** Files bigger than this are sent in parts, `context.upload`. */
export const CONTEXT_PART_BYTES = 6 * 1024 * 1024;
const UploadSchema = z.string().regex(/^[0-9a-f]{32}$/);

const entryReply = z.object({ ok: z.literal(true), entry: ContextEntrySchema });

export const listContextCommand = defineCommand({
  name: "context.list",
  group: "context",
  method: "GET",
  path: "/api/context",
  summary: "What agents may read while they build, newest first. `design` is false when no design is open, so nothing can be kept with one.",
  request: z.object({}),
  response: z.object({ entries: z.array(ContextEntrySchema), design: z.boolean() }),
});

export const addContextCommand = defineCommand({
  name: "context.add",
  group: "context",
  method: "POST",
  path: "/api/context",
  summary:
    "Save context: a link (its page is read once), text (with `replace`, over the note or transcript of that name), a file (as base64, or as the `upload` its parts made; a Word document is saved as its text; `stillsBase64`: a JPEG of a video's moments, which is what agents see of it), or a chat of the project as it is now. Text with a password or key in it is refused.",
  request: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link"), in: ForSchema, url: z.string().min(1).max(4096) }).strict(),
    z.object({ kind: z.literal("text"), in: ForSchema, name: z.string().max(200), content: z.string().min(1), replace: NameSchema.optional() }).strict(),
    z
      .object({
        kind: z.literal("file"),
        in: ForSchema,
        name: NameSchema,
        contentBase64: z.string().optional(),
        upload: UploadSchema.optional(),
        stillsBase64: z.string().optional(),
      })
      .strict(),
    z.object({ kind: z.literal("chat"), in: ForSchema, chat: ChatIdSchema }).strict(),
  ]),
  response: entryReply,
});

export const uploadContextCommand = defineCommand({
  name: "context.upload",
  group: "context",
  method: "POST",
  path: "/api/context/upload",
  summary: "The next part of a big file; the first has no `upload`. Then `context.add` takes the `upload` it answers.",
  request: z.object({ upload: UploadSchema.optional(), contentBase64: z.string().min(1) }).strict(),
  response: z.object({ ok: z.literal(true), upload: UploadSchema }),
});

export const moveContextCommand = defineCommand({
  name: "context.move",
  group: "context",
  method: "POST",
  path: "/api/context/move",
  summary: "Keep a piece of context with the whole project instead of the open design, or the other way round.",
  request: z.object({ name: NameSchema, in: PlaceSchema, to: PlaceSchema }).strict(),
  response: entryReply,
});

export const removeContextCommand = defineCommand({
  name: "context.remove",
  group: "context",
  method: "DELETE",
  path: "/api/context",
  summary: "Remove a piece of context for good.",
  request: z.object({ name: NameSchema, in: PlaceSchema }),
  response: z.object({ ok: z.literal(true) }),
});

export const contextFileCommand = defineCommand({
  name: "context.file",
  group: "context",
  method: "GET",
  path: "/api/context/file",
  summary: "A piece of context's own bytes, to show it: a picture as one, anything else as plain text.",
  request: z.object({ name: NameSchema, in: ContextEntrySchema.shape.in }),
  response: z.custom<Uint8Array>((v) => v instanceof Uint8Array),
});

/**
 * What the person keeps in Inspa Cloud of the whole project's context. Nothing goes there unless they pick it, piece by
 * piece, and it is on none of their links.
 */
export const ContextCloudSchema = z.object({
  account: z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
  /** A sign-in that waits for the person to allow it on this page. */
  waiting: z.object({ url: z.string().url() }).nullable(),
  problem: z.string().nullable(),
  items: z.array(
    ContextEntrySchema.pick({ name: true, kind: true, title: true, size: true }).extend({
      /** Against the one on this computer: `newer` and `older` say how the one here is. */
      here: z.enum(["same", "newer", "older", "missing"]),
    }),
  ),
  /** Bytes this project takes there, and what it may take. */
  used: z.number().int().min(0),
  limits: z.object({ file: z.number(), project: z.number(), items: z.number() }).nullable(),
});
export type ContextCloud = z.infer<typeof ContextCloudSchema>;

export const contextCloudCommand = defineCommand({
  name: "context.cloud",
  group: "context",
  method: "GET",
  path: "/api/context/cloud",
  summary: "What is kept of this project's context in Inspa Cloud, how much room is left, and who is signed in.",
  request: NoRequestSchema,
  response: ContextCloudSchema,
});

export const changeContextCloudCommand = defineCommand({
  name: "context.cloud.change",
  group: "context",
  method: "POST",
  path: "/api/context/cloud",
  summary:
    "`keep` a copy of a piece in Inspa Cloud (again: the newer copy), `bring` one from there to this computer, `take-out` the copy there; or `sign-in`, `cancel` it, `sign-out`.",
  request: z.discriminatedUnion("do", [
    z.object({ do: z.enum(["keep", "bring", "take-out"]), name: NameSchema }).strict(),
    z.object({ do: z.enum(["sign-in", "cancel", "sign-out"]) }).strict(),
  ]),
  response: ContextCloudSchema,
});

/** The context commands, for `COMMANDS`. */
export const contextCommands = [
  listContextCommand,
  addContextCommand,
  uploadContextCommand,
  moveContextCommand,
  removeContextCommand,
  contextFileCommand,
  contextCloudCommand,
  changeContextCloudCommand,
] as const;

/** The same on Home, about one project: its folder is `?path=` in the address, also of a POST. */
export const launcherContextCommands: readonly Command[] = contextCommands.map((c) => ({
  ...c,
  name: `launcher.${c.name}`,
  group: "launcher",
  path: c.path.replace("/api/", "/api/launcher/"),
  summary: `On Home, for the project in \`?path=\`. ${c.summary}`,
}));

/**
 * Commands: context, what the agent should know while it builds (cli `context-api.ts`; where it is kept: core
 * `context-files.ts`). `in` says whose it is: the open design's own, the whole project's, or `code`: files a team
 * committed in `inspa/context/`, which are only read.
 *
 * Refusals are {@link ErrorReplySchema} with a plain sentence in `error` and why in `reason`: 400 `invalid-request`,
 * 404 `not-found`, 409 `no-design`, 413 `too-large`, 422 `secret`.
 */
import { z } from "zod";
import { ChatIdSchema } from "./runs.js";
import { defineCommand } from "./command.js";

const PlaceSchema = z.enum(["design", "project"]);
/** Left out: the open design, or the project when none is open. */
const ForSchema = PlaceSchema.optional();
const NameSchema = z.string().min(1).max(300);

export const ContextEntrySchema = z.object({
  /** Its file's name in its folder. */
  name: z.string(),
  kind: z.enum(["link", "transcript", "doc", "chat", "picture", "file"]),
  title: z.string(),
  in: z.enum(["design", "project", "code"]),
  size: z.number().int().min(0),
  /** A link's address. */
  url: z.string().optional(),
  /** What the person should know: a link whose page couldn't be read. */
  note: z.string().optional(),
});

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
    "Save context: a link (its page is read once), pasted text, a file (base64; a Word document is saved as its text), or a chat of the project as it is now. Text with a password or key in it is refused.",
  request: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link"), in: ForSchema, url: z.string().min(1).max(4096) }).strict(),
    z.object({ kind: z.literal("text"), in: ForSchema, name: z.string().max(200), content: z.string().min(1) }).strict(),
    z.object({ kind: z.literal("file"), in: ForSchema, name: NameSchema, contentBase64: z.string() }).strict(),
    z.object({ kind: z.literal("chat"), in: ForSchema, chat: ChatIdSchema }).strict(),
  ]),
  response: entryReply,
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

/** The context commands, for `COMMANDS`. */
export const contextCommands = [listContextCommand, addContextCommand, moveContextCommand, removeContextCommand, contextFileCommand] as const;

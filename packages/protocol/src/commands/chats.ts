/**
 * Commands: the chats of a design (cli `chats-api.ts`, `thread.ts`). A design (a session) has several chats, each kept on
 * disk with its messages, so they are there after a restart.
 *
 * A message is sent with `chat` on `POST /api/edit`, `POST /api/prototypes` or `POST /api/variants`. Without `chat` it
 * goes to the design's most recent chat, or starts its first one.
 *
 * Refusals: 400 `invalid-request`, 404 `no-chat`, 409 `other-design` (a message for a chat of a design that is not
 * open), `no-design` (create before the design's first change), `running` (delete while a message is still going) and
 * `unreadable` (the chat's file is damaged; it is kept as it is, and only delete takes it away).
 */

import { z } from "zod";
import { RunQuestionSchema } from "../run.js";
import { defineCommand } from "./command.js";
import { DrawnMarkSchema } from "./agent-edit.js";
import { ReviewAskSchema } from "./reviews.js";
import { ChatIdSchema, NeedsApprovalSchema, RunIdSchema } from "./runs.js";
import { SessionThreadEntrySchema } from "./session.js";

const MAX_CHAT_TITLE = 120;
const ChatTitleSchema = z.string().trim().min(1).max(MAX_CHAT_TITLE);
const DesignIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** A page a message changed: its route and the name it has on the canvas. */
export const ChatPageSchema = z.object({ route: z.string(), name: z.string().optional() });

/** One thing the agent did: "Read src/InvoicesPage.tsx", "Edited src/StatusPill.tsx" (a `run.progress`, kept). */
export const ChatStepSchema = z.object({ at: z.string(), activity: z.string(), file: z.string().optional() });

/** A question the run asked (`run.question`), and what the designer answered. */
export const ChatQuestionSchema = RunQuestionSchema.extend({ answer: z.string().optional() });

/** One of the options a message offered. */
export const ChatOptionSchema = z.object({
  letter: z.string(),
  name: z.string().optional(),
  summary: z.string().optional(),
  files: z.array(z.string()),
});

/** One message with its answer: the thread entry, and what the chat panel shows beside it. */
export const ChatMessageSchema = SessionThreadEntrySchema.extend({
  /** `prototype`: it made or changed a prototype, not the app. */
  kind: z.enum(["app", "prototype"]),
  /** The page the designer was on. */
  route: z.string().optional(),
  /** What the designer drew on the page. */
  marks: z.array(DrawnMarkSchema).optional(),
  /** The pull request comment it asks to fix. */
  review: ReviewAskSchema.optional(),
  /** The run that answered it, as the `run.*` events name it. */
  runId: RunIdSchema.optional(),
  steps: z.array(ChatStepSchema),
  questions: z.array(ChatQuestionSchema).optional(),
  /** Ask first: why it was held, and what the designer decided. No `decision`: it still waits. */
  approval: NeedsApprovalSchema.extend({ decision: z.enum(["approved", "rejected"]).optional() }).optional(),
  options: z.array(ChatOptionSchema).optional(),
  /** The letter of the option that was kept. */
  kept: z.string().optional(),
  /** The pages it changed. */
  pages: z.array(ChatPageSchema).optional(),
  /** It added a prototype to the app: which one, its files, and what is left for a developer. */
  added: z
    .object({
      name: z.string(),
      files: z.array(z.object({ file: z.string(), isNew: z.boolean(), route: z.string().optional() })),
      developer: z.array(z.string()),
    })
    .optional(),
});

/** A chat as the list shows it, newest first. */
export const ChatSummarySchema = z.object({
  id: ChatIdSchema,
  title: z.string(),
  createdAt: z.string(),
  activeAt: z.string(),
  messages: z.number().int().min(0),
  /** The pages its messages changed. */
  pages: z.array(ChatPageSchema),
  /** The option that was last kept in it. */
  kept: ChatOptionSchema.omit({ files: true }).optional(),
  /** How its last message stands; `waiting` when it needs the designer. */
  status: z.enum(["running", "waiting", "done", "error", "stopped"]).optional(),
});

export const ChatSchema = ChatSummarySchema.omit({ messages: true }).extend({
  session: z.string().nullable(),
  messages: z.array(ChatMessageSchema),
});

const ChatParams = z.object({});
const chatReply = z.object({ ok: z.literal(true), chat: ChatSummarySchema });

export const listChatsCommand = defineCommand({
  name: "chats.list",
  group: "chats",
  method: "GET",
  path: "/api/chats",
  summary: "The chats of a design (the open one by default), most recent first. `q` keeps the ones whose title, messages, replies or files have that text.",
  request: z.object({
    session: DesignIdSchema.optional(),
    q: z.string().max(200).optional(),
    /** Answer with this chat's messages too (`chat`), or with the most recent chat's when the design doesn't have it. */
    open: z.union([ChatIdSchema, z.literal("newest")]).optional(),
  }),
  response: z.object({
    session: z.string().nullable(),
    chats: z.array(ChatSummarySchema),
    /** The chat `open` asked for. */
    chat: ChatSchema.optional(),
    /** Chat files that can't be read. They are left as they are. */
    unreadable: z.array(z.object({ id: z.string(), error: z.string() })),
  }),
});

export const getChatCommand = defineCommand({
  name: "chats.get",
  group: "chats",
  method: "GET",
  path: "/api/chats/:id",
  summary: "One chat with all its messages, oldest first.",
  request: ChatParams,
  response: z.object({ chat: ChatSchema }),
});

export const createChatCommand = defineCommand({
  name: "chats.create",
  group: "chats",
  method: "POST",
  path: "/api/chats",
  summary: "Start an empty chat in the open design. Without a title it is named after its first message.",
  request: z.object({ title: ChatTitleSchema.optional() }),
  response: chatReply,
});

export const renameChatCommand = defineCommand({
  name: "chats.rename",
  group: "chats",
  method: "POST",
  path: "/api/chats/:id/rename",
  summary: "Rename a chat.",
  request: z.object({ title: ChatTitleSchema }),
  response: chatReply,
});

export const deleteChatCommand = defineCommand({
  name: "chats.delete",
  group: "chats",
  method: "DELETE",
  path: "/api/chats/:id",
  summary: "Delete a chat with its messages and images. The changes it made to the code stay.",
  request: ChatParams,
  response: z.object({ ok: z.literal(true), id: z.string() }),
});

/** The chats' commands, for `COMMANDS`. */
export const chatsCommands = [listChatsCommand, getChatCommand, createChatCommand, renameChatCommand, deleteChatCommand] as const;

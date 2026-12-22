/**
 * The chats of a project's designs on disk. A design (a session) keeps its chats beside its own files, under the main
 * project folder whatever folder the design's code is worked on in:
 *
 *   .inspa/sessions/<session>/chats/<chat>.json      the chat with its messages
 *   .inspa/sessions/<session>/chats/<chat>/t3-0.png  an image attached to message t3
 *
 * A file that can't be read is reported ({@link readChats} `unreadable`) and left alone: its chat is never written, and
 * new chats get their own ids. Paths are made only from ids that match {@link ChatIdSchema} and {@link SESSION_RE}.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFileAtomicSync, type EditImage } from "@inspa/core";
import { ChatIdSchema, ChatMessageSchema } from "@inspa/protocol";
import type { ThreadEntry } from "./thread.js";

export interface Chat {
  id: string;
  /** The design it belongs to; absent before there is one, and then the chat is not saved. */
  session?: string;
  /** Absent until its first message names it. */
  title?: string;
  createdAt: string;
  activeAt: string;
  entries: ThreadEntry[];
}

export interface UnreadableChat {
  id: string;
  session: string;
  error: string;
}

const SESSION_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXTENSIONS: Record<EditImage["mediaType"], string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

const sessionsDir = (root: string) => join(resolve(root), ".inspa", "sessions");

/** `<root>/.inspa/sessions/<session>/chats/<chat>`: with `.json` the chat, without it the folder of its images. */
function chatPath(root: string, session: string, id: string): string {
  if (!SESSION_RE.test(session) || !ChatIdSchema.safeParse(id).success) throw new Error("Not a chat of this project");
  return join(sessionsDir(root), session, "chats", id);
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

function parseChat(text: string, session: string, id: string): Chat {
  const chat = JSON.parse(text) as Chat;
  if (chat?.id !== id || chat.session !== session || typeof chat.createdAt !== "string" || typeof chat.activeAt !== "string") throw new Error("not this chat");
  if (chat.title !== undefined && typeof chat.title !== "string") throw new Error("not this chat");
  ChatMessageSchema.array().parse(chat.entries);
  return chat;
}

/** Every saved chat of the project, and the files that can't be read. */
export function readChats(root: string): { chats: Chat[]; unreadable: UnreadableChat[] } {
  const chats: Chat[] = [];
  const unreadable: UnreadableChat[] = [];
  for (const session of list(sessionsDir(root)).filter((s) => SESSION_RE.test(s))) {
    const dir = join(sessionsDir(root), session, "chats");
    for (const name of list(dir)) {
      const id = name.replace(/\.json$/, "");
      if (id === name || !ChatIdSchema.safeParse(id).success) continue;
      try {
        chats.push(parseChat(readFileSync(join(dir, name), "utf8"), session, id));
      } catch {
        unreadable.push({ id, session, error: `This chat can't be read. Its file is damaged and was left as it is: .inspa/sessions/${session}/chats/${name}` });
      }
    }
  }
  return { chats, unreadable };
}

export function writeChat(root: string, chat: Chat & { session: string }): void {
  const file = `${chatPath(root, chat.session, chat.id)}.json`;
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileAtomicSync(file, JSON.stringify(chat), "utf8");
}

/** Delete a chat and its images. */
export function removeChat(root: string, session: string, id: string): void {
  const path = chatPath(root, session, id);
  rmSync(`${path}.json`, { force: true });
  rmSync(path, { recursive: true, force: true });
}

/** `ref` is a message's own (`t3/0`), as {@link Thread} made it. */
function imagePath(root: string, chat: Chat & { session: string }, ref: string, mediaType: EditImage["mediaType"]): string {
  if (!/^t\d+\/\d+$/.test(ref) || !EXTENSIONS[mediaType]) throw new Error("Not an image of this chat");
  return join(chatPath(root, chat.session, chat.id), `${ref.replace("/", "-")}.${EXTENSIONS[mediaType]}`);
}

export function writeChatImage(root: string, chat: Chat & { session: string }, ref: string, image: EditImage): void {
  const file = imagePath(root, chat, ref, image.mediaType);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileAtomicSync(file, Buffer.from(image.data, "base64"));
}

/** The image's bytes as base64, or undefined when the file is gone. */
export function readChatImage(root: string, chat: Chat & { session: string }, ref: string, mediaType: EditImage["mediaType"]): string | undefined {
  try {
    return readFileSync(imagePath(root, chat, ref, mediaType)).toString("base64");
  } catch {
    return undefined;
  }
}

export function removeChatImage(root: string, chat: Chat & { session: string }, ref: string, mediaType: EditImage["mediaType"]): void {
  rmSync(imagePath(root, chat, ref, mediaType), { force: true });
}

/**
 * The chats of the open design, as Chat shows them (contract: `@inspa/protocol` commands/chats.ts). The saved messages
 * are the one source for what was said, done and changed, so a reload shows the same; a run of this window
 * ({@link Run}) is laid over its message for what can still be done with it (stop, answer, keep a version).
 */
import { saidAbout, saidWords, type ChatMessageSchema, type ChatSummarySchema } from "@inspa/protocol";
import type { StoreApi } from "zustand/vanilla";
import type { Run } from "./store.js";

export type ChatMessage = (typeof ChatMessageSchema)["_zod"]["output"];
export type ChatSummary = (typeof ChatSummarySchema)["_zod"]["output"];

export interface ChatsData {
  /** The original is open: the next change starts a design of its own. */
  original: boolean;
  list: ChatSummary[];
  /** The chat that is open; null is a new one, made with its first message. */
  openId: string | null;
  title: string | null;
  messages: ChatMessage[];
  /** Why the chats couldn't be read. */
  error: string | null;
  /** The chats were not read yet: whether one is open isn't known. */
  loading?: boolean;
}

export interface ChatsHost {
  store: StoreApi<ChatsData>;
  /** Opens a chat, or a new one (null). */
  open(id: string | null): void;
  /** Keeps the chats with that text in the list; "" lists them all. */
  search(q: string): void;
}

/** What Inspa adds to the agent's words about its own check and its second tries. The pull request's text keeps it. */
const OWN_NOTE = /^(?:Check: |After the check: |The check could |The retry (?:of|after) |Needed a wider search: )/;

/** What the agent said, without Inspa's own notes; one that says what you must do yourself stays. */
export const spoken = (summary: string): string =>
  summary
    .split("\n\n")
    .filter((p) => !OWN_NOTE.test(p) || p.includes("undo this step"))
    .join("\n\n")
    .trim();

/** A message as you wrote it. */
export const saidText = (m: Pick<ChatMessage, "prompt">): string => saidWords(m.prompt);

/** What a saved message was about: the page that was picked, and the component on it. */
export function aboutText(m: ChatMessage): string | undefined {
  const { page, element } = saidAbout(m.prompt);
  if (!page) return undefined;
  const part = element ?? (m.selection.usage && typeof m.selection.component === "string" ? m.selection.component : undefined);
  return part ? `${part} on ${page}` : page;
}

/** One entry of the open chat: a saved message, the run behind it in this window, or a run not saved yet. */
export interface ChatItem {
  key: string;
  message?: ChatMessage;
  run?: Run;
}

/** The open chat, oldest first: its saved messages and what this window sent that has no message, what waits its turn last. */
export function chatItems(messages: readonly ChatMessage[], runs: readonly Run[], openId: string | null, chats = 0): ChatItem[] {
  const saved = messages
    .filter((m) => !m.replacedBy && !runs.some((r) => r.replaces === m.id))
    .map((message): ChatItem => {
      const run = runs.find((r) => r.message === message.id);
      return { key: message.id, message, ...(run ? { run } : {}) };
    });
  const known = new Set(messages.map((m) => m.id));
  // A step held before this window opened is some saved chat's, which takes it when it opens: it is in no other.
  const here = (r: Run) => (r.chat ? r.chat === openId : !chats || !r.id.startsWith("held-"));
  const rest = runs.filter((r) => (!r.message || !known.has(r.message)) && here(r)).map((run): ChatItem => ({ key: run.id, run }));
  const at = (i: ChatItem) => (i.message ? Date.parse(i.message.startedAt) : i.run!.state === "queued" ? Infinity : i.run!.at);
  return [...saved, ...rest].sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
}

/** A chat's second line in the list: "Kept version 2", "Changed Invoices", or how it stands. */
export function chatLine(c: ChatSummary): string {
  if (c.status === "waiting") return "Needs you";
  if (c.status === "running") return "Working…";
  if (c.kept) return `Kept ${versionName(c.kept.letter).toLowerCase()}`;
  if (c.status === "error") return "Didn't work";
  if (c.pages.length) {
    // A prototype is served at an address of Inspa's own.
    if (c.pages.every((p) => p.route.startsWith("/__inspa/"))) return "Made a prototype";
    const names = c.pages.filter((p) => !p.route.startsWith("/__inspa/")).map((p) => p.name ?? p.route);
    return `Changed ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` and ${names.length - 2} more` : ""}`;
  }
  return c.messages ? "No changes" : "No messages yet";
}

/** "Version 2": options are lettered on the server and numbered here. */
export function versionNumber(letter: string): number {
  return letter.toUpperCase().charCodeAt(0) - 64;
}
export const versionName = (letter: string): string => `Version ${versionNumber(letter)}`;

/** "12 min", "1 hour", "Yesterday", "3 Dec". */
export function agoText(at: string, now: number = Date.now()): string {
  const t = Date.parse(at);
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return "Now";
  if (min < 60) return `${min} min`;
  const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(t)) / 86_400_000);
  const hours = Math.floor(min / 60);
  if (days === 0) return hours === 1 ? "1 hour" : `${hours} hours`;
  if (days === 1) return "Yesterday";
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * The chats of a design (#256): every prompt with its streamed progress and its result, so the chat panel shows them as
 * conversations and picks them up again after a reload or a restart.
 *
 *   GET /api/session/thread → { session: id | null, entries: ThreadEntry[] }   (the messages of all the open design's chats)
 *   GET /api/chats…         → one design's chats, one chat with its messages   (chats-api.ts)
 *
 * A design (a session) has several chats, and a message is in one of them: the one the request names, else the one of the
 * message it reruns, else the design's most recent one, else a new one. Chats are saved beside the design's own files
 * ({@link readChats}, chats.ts). With no design (a folder with no commits) there is nowhere to save them: they are kept
 * in memory for the server run.
 *
 * Each entry's `step` is resolved live against the session: steps are matched by their checkpoint time, which survives
 * drops (later steps are renumbered), so the link to a step's diff keeps pointing at the right step. An entry whose step
 * was dropped has no `step`; one whose step is undone has `undone: true`.
 *
 * Reference images (#269) are files in the chat's folder, so the panel can show them and Retry / Edit and rerun can send
 * them again by reference (`{ ref: "t3/0" }`). Past `MAX_IMAGE_STORE` bytes a chat's oldest images are dropped first.
 *
 *   GET /api/session/thread/image?entry=t3&i=0 → the image bytes
 */
import { randomBytes } from "node:crypto";
import {
  capHistory,
  historyStep,
  stepDiff,
  type AgentEvent,
  liveSteps,
  type DrawnMark,
  type EditHistoryStep,
  type EditImage,
  type Finding,
  type Selection,
  type Session,
} from "@inspa/core";
import { saidWords, type ReviewAsk, type ChatMessageSchema, type ChatSchema, type ChatSummarySchema } from "@inspa/protocol";
import type { z } from "zod";
import { readChatImage, readChats, removeChat, removeChatImage, writeChat, writeChatImage, type Chat, type UnreadableChat } from "./chats.js";

type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ChatSummary = z.infer<typeof ChatSummarySchema>;
export type PublicChat = Omit<z.infer<typeof ChatSchema>, "messages"> & { messages: PublicThreadEntry[] };
type Approval = NonNullable<ChatMessage["approval"]>;
type Question = NonNullable<ChatMessage["questions"]>[number];
export type ChatPage = NonNullable<ChatMessage["pages"]>[number];
export type ChatOption = NonNullable<ChatMessage["options"]>[number];

export type ThreadStatus = "running" | "done" | "error" | "stopped";

export interface ThreadEntry {
  id: string;
  /** The chat it is in. */
  chat: string;
  /** Session the entry belongs to, if one was running. */
  session?: string;
  prompt: string;
  /** The selection the edit ran on, as the edit API received it (so Retry reruns it exactly). */
  selection: Selection;
  /** `prototype`: it made or changed a prototype, not the app. */
  kind: "app" | "prototype";
  /** The page the designer was on. */
  route?: string;
  /** What the designer drew on the page. */
  marks?: DrawnMark[];
  /** The pull request comment it asks to fix. */
  review?: ReviewAsk;
  /** "Start fresh": the agent got none of the chat's earlier messages, and later ones get none from before it either. */
  fresh?: true;
  status: ThreadStatus;
  /** The run that answers it, as the `run.*` events name it. */
  runId?: string;
  /** What the agent read, wrote and ran, oldest first (capped). */
  steps: ChatMessage["steps"];
  /** Progress lines, oldest first (capped). */
  progress: string[];
  questions?: Question[];
  approval?: Approval;
  options?: ChatOption[];
  /** The letter of the option that was kept. */
  kept?: string;
  summary?: string;
  /** One plain-language line (#334), shown before the summary. */
  headline?: string;
  error?: string;
  reason?: string;
  /** What kind of failure, when the agent could tell. */
  errorKind?: string;
  files: string[];
  pages?: ChatPage[];
  added?: ChatMessage["added"];
  findings?: Finding[];
  durationMs?: number;
  /** Checkpoint time of the step this edit made, used to find it again after drops. */
  stepAt?: string;
  /** The entry this one reran ("Edit and rerun"); that one is then `replacedBy` this. */
  replaces?: string;
  replacedBy?: string;
  startedAt: string;
  /** Reference images (#269): what was attached, without the bytes (see `Thread.image`). */
  images?: ThreadImageInfo[];
}

export interface ThreadImageInfo {
  mediaType: EditImage["mediaType"];
  name?: string;
  /** `entry/index`, to send the image again (`{ ref }`) or fetch it. */
  ref: string;
  /** Its size as base64; 0 once the bytes were dropped. */
  size: number;
}

export interface PublicThreadEntry extends Omit<ThreadEntry, "stepAt" | "fresh" | "images"> {
  /** The session step this edit made, if it still exists. */
  step?: number;
  /** True when that step is undone (after the current step). */
  undone?: boolean;
  /** `url`: where the UI loads the thumbnail from; absent once the bytes were dropped. */
  images?: Array<Omit<ThreadImageInfo, "size"> & { url?: string }>;
}

/** Max progress lines, and max agent steps, kept per entry. */
export const MAX_PROGRESS = 50;
export const MAX_STEPS = 200;
/** Max bytes of reference images (base64) kept per chat (#269). */
export const MAX_IMAGE_STORE = 64 * 1024 * 1024;
/** shortcut: progress is saved at most this often, so a crash can lose the last steps of a run; every other change is saved at once. */
const SAVE_PROGRESS_MS = 1000;
/** How many of a chat's earlier messages the agent is given at most, and how many of them with their diff. */
const MAX_CONTEXT = 20;
const MAX_CONTEXT_DIFFS = 3;
const MAX_TITLE = 60;
/** The agent's write tools: their steps are the `file-changed` events, which say what was really written. */
const WRITE_TOOLS = /^(edit|write|multiedit|notebookedit|delete)$/i;

export function imageUrl(ref: string): string {
  const [entry, i] = ref.split("/");
  return `/api/session/thread/image?entry=${encodeURIComponent(entry ?? "")}&i=${encodeURIComponent(i ?? "")}`;
}

/** A chat's title from its first message: its first line, cut at a word. */
function titleOf(prompt: string): string {
  const line = prompt.trim().split(/\r?\n/)[0]!.trim();
  if (line.length <= MAX_TITLE) return line;
  const cut = line.slice(0, MAX_TITLE);
  return `${cut.replace(/\s+\S*$/, "") || cut}…`;
}

/** A chat's title. One saved before titles left Inspa's own instructions out is named again from its first message. */
function shownTitle(chat: Chat): string {
  const first = chat.entries[0]?.prompt;
  if (chat.title && first && chat.title === titleOf(first.replace(/^New screen: /, ""))) return titleOf(saidWords(first));
  return chat.title ?? "New chat";
}

/**
 * One progress line for a core `EditEvent`, mirroring the UI's `describeEvent`. A parallel
 * multi-select (#1367) runs one agent call per file: each line then starts with its file's name.
 */
export function progressLine(e: {
  type: string;
  summary?: string;
  files?: string[];
  event?: { message?: string };
  group?: { file?: string };
  file?: string;
  state?: string;
  message?: string;
  items?: Array<{ file: string; screen?: string }>;
}): string | null {
  const name = (file: string | undefined) => (file ? file.split("/").pop()! : "");
  switch (e.type) {
    case "started":
      return "Starting your agent…";
    case "plan":
      // An open run's plan (#1133): one line, each file with its screen.
      return e.items?.length
        ? `Plan: ${e.items.map((i) => `${name(i.file)}${i.screen ? ` (${i.screen === "*" ? "every screen" : i.screen})` : ""}`).join(", ")}`
        : null;
    case "context":
      return e.summary ? `Context: ${e.summary}` : "Built the context";
    case "agent-output":
      return e.event?.message ? (e.group?.file ? `${name(e.group.file)}: ${e.event.message}` : e.event.message) : null;
    case "group":
      if (e.state === "running") return `${name(e.file)}: started`;
      if (e.state === "failed") return `${name(e.file)}: failed. ${e.message ?? ""}`.trim();
      return e.state === "done" ? `${name(e.file)}: done` : null;
    case "files-changed":
      return e.files?.length ? `Changed ${e.files.join(", ")}` : null;
    default:
      return null;
  }
}

/** Why a chat can't take what was asked of it. */
export class ChatError extends Error {
  constructor(
    readonly reason: "no-chat" | "unreadable" | "running" | "other-design",
    message: string,
  ) {
    super(message);
  }
}

export class Thread {
  private chats: Chat[] = [];
  private unreadable: UnreadableChat[] = [];
  private loaded = false;
  private next = 1;
  /** Image bytes by ref, of chats that are not on disk. */
  private readonly images = new Map<string, EditImage>();
  private readonly savedAt = new Map<string, number>();

  /** `root`: the main project folder, where the chats are saved. Without it they are kept in memory only. */
  constructor(
    private readonly root?: string,
    private readonly maxImageBytes = MAX_IMAGE_STORE,
  ) {}

  /** Every design's chats are read at the first use, so message ids stay unique in the project. */
  private all(): Chat[] {
    if (!this.loaded) {
      this.loaded = true;
      if (this.root) ({ chats: this.chats, unreadable: this.unreadable } = readChats(this.root));
      for (const e of this.entries()) {
        this.next = Math.max(this.next, Number(e.id.slice(1)) + 1);
        // Its agent went with the server that ran it.
        if (e.status === "running") Object.assign(e, { status: "stopped", reason: "interrupted", error: "Inspa closed while this was running." });
      }
    }
    return this.chats;
  }

  private entries(): ThreadEntry[] {
    return this.all().flatMap((c) => c.entries);
  }

  private onDisk(chat: Chat): chat is Chat & { session: string } {
    return !!this.root && !!chat.session;
  }

  /** A chat that can't be saved is still kept for this server run: a full disk never fails an edit. */
  private save(chat: Chat): void {
    if (!this.onDisk(chat)) return;
    this.savedAt.set(chat.id, Date.now());
    try {
      writeChat(this.root!, chat);
    } catch (e) {
      console.error("inspa: a chat was not saved:", e instanceof Error ? e.message : e);
    }
  }

  private chatOfEntry(e: ThreadEntry): Chat {
    return this.all().find((c) => c.id === e.chat)!;
  }

  /** Change an entry and save its chat. */
  private update(e: ThreadEntry | undefined, change: (e: ThreadEntry) => void): void {
    if (!e) return;
    change(e);
    this.save(this.chatOfEntry(e));
  }

  /** The chat `id`; throws {@link ChatError} when there is none, or its file can't be read. */
  private chat(id: string): Chat {
    const chat = this.all().find((c) => c.id === id);
    if (chat) return chat;
    const bad = this.unreadable.find((c) => c.id === id);
    throw bad ? new ChatError("unreadable", bad.error) : new ChatError("no-chat", "There is no such chat.");
  }

  /** The chat a message for `session` can go to; throws {@link ChatError} for a chat of another design. */
  assertIn(id: string, session: string | undefined): void {
    if (this.chat(id).session !== session) throw new ChatError("other-design", "That chat is in another design. Open that design first.");
  }

  createChat(session: string | undefined, title?: string): Chat {
    const at = new Date().toISOString();
    const chat: Chat = {
      id: `c${randomBytes(6).toString("hex")}`,
      ...(session ? { session } : {}),
      ...(title ? { title } : {}),
      createdAt: at,
      activeAt: at,
      entries: [],
    };
    this.all().push(chat);
    this.save(chat);
    return chat;
  }

  renameChat(id: string, title: string): void {
    const chat = this.chat(id);
    chat.title = title;
    this.save(chat);
  }

  /** A design was deleted: its chats go with it. */
  deleteChatsOf(session: string): void {
    for (const chat of [...this.all(), ...this.unreadable]) if (this.root && chat.session === session) removeChat(this.root, session, chat.id);
    this.chats = this.chats.filter((c) => c.session !== session);
    this.unreadable = this.unreadable.filter((c) => c.session !== session);
  }

  /** Delete a chat with its images. A damaged one can go too: that is the designer's to say. */
  deleteChat(id: string): void {
    const chat = this.all().find((c) => c.id === id) ?? this.unreadable.find((c) => c.id === id);
    if (!chat) throw new ChatError("no-chat", "There is no such chat.");
    if ("entries" in chat && chat.entries.some((e) => e.status === "running")) throw new ChatError("running", "Stop the message that is still going first.");
    if (this.root && chat.session) removeChat(this.root, chat.session, id);
    this.chats = this.chats.filter((c) => c !== chat);
    this.unreadable = this.unreadable.filter((c) => c !== chat);
    for (const ref of this.images.keys()) if ("entries" in chat && chat.entries.some((e) => ref.startsWith(`${e.id}/`))) this.images.delete(ref);
  }

  start(input: {
    prompt: string;
    selection: Selection;
    session?: string;
    chat?: string;
    kind?: ThreadEntry["kind"];
    route?: string;
    marks?: DrawnMark[];
    review?: ReviewAsk;
    fresh?: boolean;
    replaces?: string;
    images?: EditImage[];
  }): ThreadEntry {
    const old = input.replaces ? this.get(input.replaces) : undefined;
    const named = input.chat ?? (old?.session === input.session ? old?.chat : undefined);
    // A chat deleted while the message was being set up is made again rather than failing it.
    const chat = (named ? this.all().find((c) => c.id === named) : this.latest(input.session)) ?? this.createChat(input.session);
    const entry: ThreadEntry = {
      id: `t${this.next++}`,
      chat: chat.id,
      prompt: input.prompt,
      selection: input.selection,
      kind: input.kind ?? "app",
      ...(input.route ? { route: input.route } : {}),
      ...(input.marks?.length ? { marks: input.marks } : {}),
      ...(input.review ? { review: input.review } : {}),
      ...(input.fresh ? { fresh: true as const } : {}),
      status: "running",
      steps: [],
      progress: [],
      files: [],
      startedAt: new Date().toISOString(),
      ...(input.session ? { session: input.session } : {}),
    };
    if (input.images?.length) entry.images = input.images.map((img, i) => this.keepImage(chat, `${entry.id}/${i}`, img));
    if (old) {
      entry.replaces = old.id;
      this.update(old, (e) => (e.replacedBy = entry.id));
    }
    chat.entries.push(entry);
    chat.title ??= titleOf(saidWords(input.prompt));
    chat.activeAt = entry.startedAt;
    this.trimImages(chat);
    this.save(chat);
    return entry;
  }

  private keepImage(chat: Chat, ref: string, img: EditImage): ThreadImageInfo {
    const info: ThreadImageInfo = { mediaType: img.mediaType, ...(img.name ? { name: img.name } : {}), ref, size: img.data.length };
    if (!this.onDisk(chat)) this.images.set(ref, img);
    else {
      try {
        writeChatImage(this.root!, chat, ref, img);
      } catch (e) {
        console.error("inspa: an image was not saved in its chat:", e instanceof Error ? e.message : e);
        info.size = 0;
      }
    }
    return info;
  }

  /** Drop the oldest messages' image bytes until the chat's fit (the newest message's are always kept). */
  private trimImages(chat: Chat): void {
    let size = chat.entries.flatMap((e) => e.images ?? []).reduce((n, img) => n + img.size, 0);
    for (const img of chat.entries.slice(0, -1).flatMap((e) => e.images ?? [])) {
      if (size <= this.maxImageBytes) return;
      size -= img.size;
      img.size = 0;
      this.images.delete(img.ref);
      if (this.onDisk(chat)) removeChatImage(this.root!, chat, img.ref, img.mediaType);
    }
  }

  /** A reference image by its `ref` (`entry/index`), while its bytes are kept. */
  image(ref: string): EditImage | undefined {
    const e = this.get(ref.split("/")[0]!);
    const info = e?.images?.find((img) => img.ref === ref && img.size > 0);
    if (!e || !info) return undefined;
    const chat = this.chatOfEntry(e);
    if (!this.onDisk(chat)) return this.images.get(ref);
    const data = readChatImage(this.root!, chat, ref, info.mediaType);
    return data === undefined ? undefined : { mediaType: info.mediaType, data, ...(info.name ? { name: info.name } : {}) };
  }

  get(id: string): ThreadEntry | undefined {
    return this.entries().find((e) => e.id === id);
  }

  private byRun(runId: string): ThreadEntry | undefined {
    return this.entries().find((e) => e.runId === runId);
  }

  /** The chat whose message run `runId` answers, for its events. */
  chatOf(runId: string): string | undefined {
    return this.byRun(runId)?.chat;
  }

  progress(id: string, line: string): void {
    this.go(id, (e) => {
      e.progress.push(line);
      if (e.progress.length > MAX_PROGRESS) e.progress.splice(0, e.progress.length - MAX_PROGRESS);
    });
  }

  /** What the agent did, from its own events: files read and written, commands run. Its prose and status lines are not steps. */
  step(id: string, event: AgentEvent): void {
    if (event.type !== "file-changed" && (event.type !== "tool" || WRITE_TOOLS.test(event.tool))) return;
    const step = event.type === "file-changed" ? { activity: `Edited ${event.file}`, file: event.file } : { activity: event.message };
    this.go(id, (e) => {
      if (e.steps.at(-1)?.activity === step.activity) return;
      e.steps.push({ at: new Date().toISOString(), ...step });
      if (e.steps.length > MAX_STEPS) e.steps.shift();
    });
  }

  private go(id: string, change: (e: ThreadEntry) => void): void {
    const e = this.get(id);
    if (!e) return;
    change(e);
    if (Date.now() - (this.savedAt.get(e.chat) ?? 0) >= SAVE_PROGRESS_MS) this.save(this.chatOfEntry(e));
  }

  /** The run that answers the entry has its id. */
  run(id: string, runId: string): void {
    this.update(this.get(id), (e) => (e.runId = runId));
  }

  /** `ask_designer`: the run asks and waits. */
  asked(runId: string, question: Question): void {
    this.update(this.byRun(runId), (e) => (e.questions = [...(e.questions ?? []), question]));
  }

  answered(runId: string, questionId: string, answer: string): void {
    this.update(this.byRun(runId), (e) => {
      const q = e.questions?.find((x) => x.questionId === questionId);
      if (q) q.answer = answer;
    });
  }

  /** The edit finished: `done` / `error` with core's event fields. */
  finish(
    id: string,
    end:
      | {
          type: "done";
          summary?: string;
          headline?: string;
          files: string[];
          findings?: Finding[];
          durationMs?: number;
          needsApproval?: Approval;
        }
      | { type: "error"; message: string; reason: string; files?: string[]; agentErrorKind?: string },
    pages: ChatPage[] = [],
  ): void {
    const entry = this.get(id);
    if (entry) this.chatOfEntry(entry).activeAt = new Date().toISOString();
    this.update(entry, (e) => {
      if (end.type === "done") {
        e.status = "done";
        if (end.summary) e.summary = end.summary;
        if (end.headline) e.headline = end.headline;
        e.files = end.files;
        if (pages.length) e.pages = pages;
        if (end.findings) e.findings = end.findings;
        if (end.durationMs !== undefined) e.durationMs = end.durationMs;
        if (end.needsApproval) e.approval = end.needsApproval;
      } else {
        e.status = end.reason === "cancelled" ? "stopped" : "error";
        e.error = end.message;
        e.reason = end.reason;
        if (end.agentErrorKind) e.errorKind = end.agentErrorKind;
        e.files = end.files ?? [];
      }
    });
  }

  /** The message that added a prototype to the app, already done: nobody ran for it. */
  added(input: {
    prompt: string;
    session?: string;
    chat?: string;
    summary: string;
    pages: ChatPage[];
    added: NonNullable<ChatMessage["added"]>;
    stepAt?: string;
  }): void {
    const { id } = this.start({
      prompt: input.prompt,
      selection: { src: input.added.files[0]?.file ?? "" },
      ...(input.session ? { session: input.session } : {}),
      ...(input.chat ? { chat: input.chat } : {}),
    });
    this.finish(id, { type: "done", summary: input.summary, files: input.added.files.map((f) => f.file) }, input.pages);
    this.update(this.get(id), (e) => Object.assign(e, { added: input.added, ...(input.stepAt ? { stepAt: input.stepAt } : {}) }));
  }

  setStep(id: string, at: string): void {
    this.update(this.get(id), (e) => (e.stepAt = at));
  }

  /** The designer decided on a held change; `at`: the checkpoint time of the step an approved one made. */
  decided(runId: string, decision: NonNullable<Approval["decision"]>, at?: string): void {
    this.update(
      this.entries().find((e) => e.approval?.id === runId),
      (e) => {
        e.approval!.decision = decision;
        // The summary ends with why it waited (core `askFirstNote`): it no longer does.
        if (e.summary) e.summary = e.summary.replace(/\s*Held for your approval before it lands: [^\n]*$/, "");
        if (at) e.stepAt = at;
      },
    );
  }

  /** The options a message offers now (made, retried, combined). */
  offer(id: string, options: ChatOption[]): void {
    this.update(this.get(id), (e) => (e.options = options));
  }

  /** One of the options was kept: it landed as a step, or is held for approval. */
  keep(id: string, letter: string, change: { files: string[]; pages: ChatPage[]; stepAt?: string; approval?: Approval }): void {
    const entry = this.get(id);
    if (entry) this.chatOfEntry(entry).activeAt = new Date().toISOString();
    this.update(entry, (e) => Object.assign(e, { kept: letter, ...change }));
  }

  /** Where an entry's step is in the session: `n`, 0 when it was dropped, undefined when it made none. */
  private stepOf(e: ThreadEntry, s: Session | undefined): number | undefined {
    if (!e.stepAt || !s) return undefined;
    return Math.max(0, s.checkpoints.map((c) => c.at).lastIndexOf(e.stepAt));
  }

  /** Its change is in the design: not held or rejected, not dropped, not undone. */
  private landed(e: ThreadEntry, s: Session | undefined): boolean {
    const n = this.stepOf(e, s);
    return e.status === "done" && (!e.approval || e.approval.decision === "approved") && n !== 0 && !(n && !liveSteps(s!).includes(n));
  }

  /**
   * What was said in the chat before message `id`, for the agent: newest first and capped as every follow-up's history
   * is, and the run it follows, so an adapter that still holds that run's conversation goes on in it.
   */
  async context(id: string, s: Session | undefined): Promise<{ history: EditHistoryStep[]; followsRun?: string }> {
    const entry = this.get(id);
    if (!entry) return { history: [] };
    const { entries } = this.chatOfEntry(entry);
    const here = entries.indexOf(entry);
    const since = Math.max(
      0,
      entries
        .slice(0, here + 1)
        .map((e) => !!e.fresh)
        .lastIndexOf(true),
    );
    const before = entries.slice(since, here);
    const earlier = before
      .filter((e) => this.landed(e, s) && (!e.options || e.kept))
      .slice(-MAX_CONTEXT)
      .reverse();
    const history = await Promise.all(
      earlier.map(async (e, i) => {
        const n = i < MAX_CONTEXT_DIFFS ? this.stepOf(e, s) : undefined;
        const diffs = n ? await stepDiff(s!, n).catch(() => []) : [];
        const option = e.options?.find((o) => o.letter === e.kept);
        const summary = option ? `Kept option ${option.letter.toUpperCase()}${option.name ? ` (${option.name})` : ""}. ${option.summary ?? ""}` : e.summary;
        return historyStep({
          prompt: e.prompt,
          src: e.selection.src,
          ...(e.selection.component ? { component: e.selection.component } : {}),
          files: e.files,
          ...(summary ? { summary } : {}),
          diffs,
        });
      }),
    );
    const last = before.at(-1);
    return { history: capHistory(history), ...(last?.runId && last === earlier[0] ? { followsRun: last.runId } : {}) };
  }

  private publicEntry(e: ThreadEntry, s: Session | undefined): PublicThreadEntry {
    const { stepAt: _at, fresh: _fresh, images, ...rest } = e;
    const n = this.stepOf(e, s);
    return structuredClone({
      ...rest,
      ...(images ? { images: images.map(({ size, ...img }) => ({ ...img, ...(size ? { url: imageUrl(img.ref) } : {}) })) } : {}),
      ...(n ? { step: n, ...(!liveSteps(s!).includes(n) ? { undone: true } : {}) } : {}),
    });
  }

  /** The current session's entries in all its chats, oldest first, with steps resolved against it. */
  list(s: Session | undefined): PublicThreadEntry[] {
    return this.entries()
      .filter((e) => e.session === s?.id)
      .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
      .map((e) => this.publicEntry(e, s));
  }

  summary(chatId: string, s: Session | undefined): ChatSummary {
    const chat = this.chat(chatId);
    const landed = chat.entries.filter((e) => this.landed(e, s)).reverse();
    const pages = new Map(landed.flatMap((e) => e.pages ?? []).map((p) => [p.route, p]));
    const picked = landed.find((e) => e.kept);
    const kept = picked?.options?.find((o) => o.letter === picked.kept);
    const last = chat.entries.at(-1);
    const waits = last && ((last.status === "running" && last.questions?.some((q) => q.answer === undefined)) || (last.approval && !last.approval.decision));
    return {
      id: chat.id,
      title: shownTitle(chat),
      createdAt: chat.createdAt,
      activeAt: chat.activeAt,
      messages: chat.entries.length,
      pages: [...pages.values()],
      ...(kept ? { kept: { letter: kept.letter, ...(kept.name ? { name: kept.name } : {}), ...(kept.summary ? { summary: kept.summary } : {}) } } : {}),
      ...(last ? { status: waits ? "waiting" : last.status } : {}),
    };
  }

  /** The chats of design `session`, most recent first; `q` keeps the ones with that text in them. */
  chatsOf(session: string | undefined, s: Session | undefined, q = ""): { chats: ChatSummary[]; unreadable: Array<Omit<UnreadableChat, "session">> } {
    const want = q.trim().toLowerCase();
    const text = (c: Chat) =>
      [
        shownTitle(c),
        ...c.entries.flatMap((e) => [
          saidWords(e.prompt),
          e.headline,
          e.summary,
          ...e.files,
          ...(e.questions ?? []).flatMap((x) => [x.text, x.answer]),
          ...(e.options ?? []).map((o) => o.name),
        ]),
      ]
        .join("\n")
        .toLowerCase();
    return {
      chats: this.all()
        .filter((c) => c.session === session && (!want || text(c).includes(want)))
        .sort((a, b) => b.activeAt.localeCompare(a.activeAt))
        .map((c) => this.summary(c.id, s)),
      unreadable: this.unreadable.filter((c) => c.session === session).map(({ id, error }) => ({ id, error })),
    };
  }

  private latest(session: string | undefined): Chat | undefined {
    return this.all()
      .filter((c) => c.session === session)
      .reduce<Chat | undefined>((a, c) => (a && a.activeAt > c.activeAt ? a : c), undefined);
  }

  /** The chat of design `session` to open: `id` when it has it, else its most recent one. */
  openIn(session: string | undefined, id: string): string | undefined {
    return (this.all().find((c) => c.id === id && c.session === session) ?? this.latest(session))?.id;
  }

  /** The design chat `id` is in. */
  sessionOf(id: string): string | undefined {
    return this.chat(id).session;
  }

  /** One chat with its messages, oldest first. */
  publicChat(id: string, s: Session | undefined): PublicChat {
    const { messages: _n, ...summary } = this.summary(id, s);
    const chat = this.chat(id);
    return { ...summary, session: chat.session ?? null, messages: chat.entries.map((e) => this.publicEntry(e, s)) };
  }
}

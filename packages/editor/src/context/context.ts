/**
 * Context: what the agent should know while it builds (call transcripts, references, briefs, links, earlier chats), as
 * the editor has it: one list, read again when something is saved and when another design opens.
 */
import { useEffect, useSyncExternalStore } from "react";
import { attachToComposer } from "../composer/attach.js";
import { useCommands, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

/** One saved piece. `in`: the open design's own, the whole project's, or a file that comes with the project's code. */
export interface ContextItem {
  name: string;
  kind: "link" | "transcript" | "doc" | "chat" | "picture" | "file";
  title: string;
  in: "design" | "project" | "code";
  size: number;
  url?: string;
  note?: string;
}

export type ContextPlace = "design" | "project";

/** Without `in` it goes to the open design, or to the project when none is open. */
export type NewContext = { in?: ContextPlace } & (
  | { kind: "link"; url: string }
  | { kind: "text"; name: string; content: string }
  | { kind: "file"; name: string; contentBase64: string }
  | { kind: "chat"; chat: string }
);

/** The host's side; each rejects with a sentence. */
export interface ContextCommands {
  list: () => Promise<{ entries: ContextItem[]; design: boolean }>;
  add: (what: NewContext) => Promise<ContextItem>;
  move: (item: ContextItem, to: ContextPlace) => Promise<ContextItem>;
  remove: (item: ContextItem) => Promise<void>;
  /** Where a picture's or a text's own bytes are. */
  fileUrl: (item: ContextItem) => string;
}

export interface ContextList {
  items: readonly ContextItem[];
  /** A design is open, so something can be kept with it alone. */
  design: boolean;
  loaded: boolean;
  failed?: string;
}

const NONE: ContextList = { items: [], design: false, loaded: false };
let list = NONE;
const listeners = new Set<() => void>();
const set = (next: ContextList) => {
  list = next;
  for (const l of listeners) l();
};
let asked = 0;

export async function readContext(cmd: ContextCommands): Promise<void> {
  const mine = ++asked;
  try {
    const { entries, design } = await cmd.list();
    if (mine === asked) set({ items: entries, design, loaded: true });
  } catch (e) {
    if (mine === asked) set({ ...list, loaded: true, failed: said(e) });
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The list, read when this mounts and when another design opens. */
export function useContextList(): ContextList {
  const { context } = useCommands();
  const open = useSession((s) => s.designs?.open);
  useEffect(() => {
    if (context) void readContext(context);
  }, [context, open]);
  return useSyncExternalStore(subscribe, () => list);
}

export const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "It wasn't saved. Try again.");

const base64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("That file couldn't be read."));
    reader.onload = () => {
      const data = String(reader.result);
      resolve(data.slice(data.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });

/** Saves files one by one; answers what was saved, and why the rest wasn't. */
export async function saveFiles(cmd: ContextCommands, files: readonly File[], place?: ContextPlace): Promise<{ saved: ContextItem[]; failed: string | null }> {
  const saved: ContextItem[] = [];
  let failed: string | null = null;
  for (const f of files) {
    try {
      saved.push(await cmd.add({ kind: "file", name: f.name || "Picture.png", contentBase64: await base64(f), ...(place ? { in: place } : {}) }));
    } catch (e) {
      failed = files.length > 1 ? `${f.name}: ${said(e)}` : said(e);
    }
  }
  await readContext(cmd);
  return { saved, failed };
}

/** "Saved Kickoff call for this design". */
export function savedWords(saved: readonly ContextItem[]): string {
  const what = saved.length === 1 ? saved[0]!.title : `${saved.length} files`;
  return `Saved ${what} for ${saved[0]!.in === "design" ? "this design" : "the whole project"}`;
}

/** What a message about saved files says, so its run reads them. */
export const askToUse = (saved: readonly ContextItem[]): string => `Use ${saved.map((i) => `"${i.title}"`).join(", ")} from the saved context.`;

/** Files given to the chat that a message can't carry (a PDF, a transcript): saved, and named in the message. */
export async function saveForMessage(cmd: ContextCommands, files: readonly File[]): Promise<void> {
  const { saved, failed } = await saveFiles(cmd, files);
  if (saved.length) {
    toast(savedWords(saved));
    attachToComposer(askToUse(saved));
  }
  if (failed) toast(failed);
}

/** What was said in a chat, for every design: a later one can build on it. */
export async function keepChat(cmd: ContextCommands, chat: string): Promise<void> {
  await cmd.add({ kind: "chat", chat, in: "project" }).then(
    (item) => toast(savedWords([item])),
    (e: unknown) => toast(said(e)),
  );
  await readContext(cmd);
}

/** A picture that was sent with one message, for the ones after it too. */
export async function keepPicture(cmd: ContextCommands, url: string, name: string | undefined): Promise<void> {
  try {
    const blob = await (await fetch(url)).blob();
    const { saved, failed } = await saveFiles(cmd, [new File([blob], name ?? `Reference picture.${blob.type.split("/")[1]}`, { type: blob.type })]);
    toast(saved.length ? savedWords(saved) : failed!);
  } catch (e) {
    toast(said(e));
  }
}

/**
 * Context: what the agent should know while it builds (call transcripts, references, briefs, links, earlier chats), as
 * the editor and Home have it: one list for a project, read again when something is saved.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { CONTEXT_PART_BYTES, type ContextCloud, MAX_CONTEXT_MEDIA_MB } from "@inspa/protocol";
import { videoStills } from "./videoStills.js";

/** One saved piece. `in`: the open design's own, the whole project's, or a file that comes with the project's code. */
export interface ContextItem {
  name: string;
  kind: "link" | "transcript" | "doc" | "chat" | "picture" | "video" | "audio" | "file";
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
  | { kind: "text"; name: string; content: string; replace?: string }
  | { kind: "file"; name: string; contentBase64?: string; upload?: string; stillsBase64?: string }
  | { kind: "chat"; chat: string }
);

export type CloudChange = { do: "keep" | "bring" | "take-out"; name: string } | { do: "sign-in" | "cancel" | "sign-out" };

/** The host's side, of the open project in the editor or of one on Home; each rejects with a sentence. */
export interface ContextCommands {
  list: () => Promise<{ entries: ContextItem[]; design: boolean }>;
  add: (what: NewContext) => Promise<ContextItem>;
  /** The next part of a big file, to `add` by what the last one answers. */
  upload: (contentBase64: string, upload?: string) => Promise<string>;
  move: (item: ContextItem, to: ContextPlace) => Promise<ContextItem>;
  remove: (item: ContextItem) => Promise<void>;
  /** Where a picture's or a text's own bytes are. */
  fileUrl: (item: ContextItem) => string;
  /** What the person keeps of it in Inspa Cloud, picked piece by piece. */
  cloud: () => Promise<ContextCloud>;
  changeCloud: (change: CloudChange) => Promise<ContextCloud>;
}

export interface ContextList {
  items: readonly ContextItem[];
  /** A design is open, so something can be kept with it alone. */
  design: boolean;
  loaded: boolean;
  failed?: string;
}

const NONE: ContextList = { items: [], design: false, loaded: false };
interface Held {
  list: ContextList;
  asked: number;
  listeners: Set<() => void>;
}
/** One list for each project somebody looks at. */
const held = new WeakMap<ContextCommands, Held>();
function heldBy(cmd: ContextCommands): Held {
  let h = held.get(cmd);
  if (!h) held.set(cmd, (h = { list: NONE, asked: 0, listeners: new Set() }));
  return h;
}

export async function readContext(cmd: ContextCommands): Promise<void> {
  const h = heldBy(cmd);
  const mine = ++h.asked;
  const set = (next: ContextList) => {
    if (mine !== h.asked) return;
    h.list = next;
    for (const l of h.listeners) l();
  };
  try {
    const { entries, design } = await cmd.list();
    set({ items: entries, design, loaded: true });
  } catch (e) {
    set({ ...h.list, loaded: true, failed: said(e) });
  }
}

/** The list, read when this mounts and when `about` changes. */
export function useContextOf(cmd: ContextCommands | undefined, about?: unknown): ContextList {
  useEffect(() => {
    if (!cmd) return;
    const read = () => void readContext(cmd);
    read();
    // Home and the project's other tabs add to the same context.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [cmd, about]);
  const subscribe = useCallback(
    (l: () => void) => {
      if (!cmd) return () => {};
      const { listeners } = heldBy(cmd);
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    [cmd],
  );
  return useSyncExternalStore(subscribe, () => (cmd ? heldBy(cmd).list : NONE));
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

const MB = 1024 * 1024;

/** A file with its bytes: in parts when it is big, and a video with pictures of its moments for the agent. */
async function sendFile(cmd: ContextCommands, f: File, place: ContextPlace | undefined, onDone?: (part: number) => void): Promise<ContextItem> {
  const name = f.name || "Picture.png";
  if (f.size > MAX_CONTEXT_MEDIA_MB * MB) throw new Error(`That file is too big. The most is ${MAX_CONTEXT_MEDIA_MB} MB.`);
  const what = { kind: "file" as const, name, ...(place ? { in: place } : {}) };
  const stills = f.type.startsWith("video/") ? await videoStills(f) : null;
  const more = stills ? { stillsBase64: stills } : {};
  if (f.size <= CONTEXT_PART_BYTES) return cmd.add({ ...what, ...more, contentBase64: await base64(f) });
  let upload: string | undefined;
  for (let at = 0; at < f.size; at += CONTEXT_PART_BYTES) {
    onDone?.(at / f.size);
    upload = await cmd.upload(await base64(f.slice(at, at + CONTEXT_PART_BYTES)), upload);
  }
  return cmd.add({ ...what, ...more, upload: upload! });
}

/** Saves files one by one; answers what was saved, and why the rest wasn't. `onDone` hears how far a big one is, 0 to 1. */
export async function saveFiles(
  cmd: ContextCommands,
  files: readonly File[],
  place?: ContextPlace,
  onDone?: (name: string, part: number) => void,
): Promise<{ saved: ContextItem[]; failed: string | null }> {
  const saved: ContextItem[] = [];
  let failed: string | null = null;
  for (const f of files) {
    try {
      saved.push(await sendFile(cmd, f, place, (part) => onDone?.(f.name, part)));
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

/**
 * Designer notes (#290): short notes pinned to elements of the canvas, kept with the
 * design session and listed in its handoff PR body for the reviewing engineer.
 *
 *   const n = await addNote(session, { src: "src/Table.tsx:42:5", component: "InvoiceTable", route: "/", text: "kept 16px to align with the table" });
 *   await updateNote(session, n.id, { text: "…" });
 *   await syncNotes(session, presentSrcs);   // notes whose element is gone become "detached"
 *   designerNotesSection(notes)              // the PR body's "Designer notes" section
 *
 * Notes live in `<root>/.inspa/session-notes/<session id>.json` (scratch, never
 * committed). They belong to one session: a new session starts with none, so a
 * dropped/replaced session's notes are gone from the UI and the PR.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { ensureScratchDir } from "../scratch.js";
import type { Session } from "./session.js";

export interface DesignerNote {
  id: string;
  /** 1-based marker number, stable for the note's life (never reused within a session). */
  n: number;
  /** `data-inspa-src` of the element: repo-relative `file:line:col` (or `file:line`); `frame:<id>` for a whole page, `layer:<id>` for a drawing. */
  src: string;
  /** Component name, when known. */
  component?: string;
  /** Which element written at `src` it is (0 = the first): a row of a list shares its source with its siblings. */
  nth?: number;
  /** App route the note was made on. */
  route?: string;
  text: string;
  /** True when the element is no longer on the page; `src` is its last known location. */
  detached?: boolean;
  /** Resolved in Review (Ink v8): kept, greyed, and left out of the handoff's notes. */
  resolved?: boolean;
  /** Handed to the chat ("Send comments to chat"). */
  sent?: boolean;
  /** Who pinned it (E13 PP-5): a person's name; none on a note made before authors. */
  author?: string;
  /** The people the text @mentions (PP-6), by name. */
  mentions?: string[];
  /** The thread under the pin (PP-6), oldest first. */
  replies?: NoteReply[];
  /** Who resolved it, and when. */
  resolvedBy?: string;
  at: string;
  updatedAt?: string;
}

/** One reply in a pin's thread. */
export interface NoteReply {
  id: string;
  author: string;
  text: string;
  mentions?: string[];
  at: string;
}

export interface NoteInput {
  src: string;
  nth?: number;
  component?: string;
  route?: string;
  text: string;
  author?: string;
  mentions?: string[];
}

export class NoteError extends Error {}

const MAX_TEXT = 2000;
const MAX_NOTES = 200;
const MAX_REPLIES = 200;

const cleanName = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : undefined);
const cleanMentions = (v: unknown): string[] | undefined => {
  const list = Array.isArray(v) ? [...new Set(v.map(cleanName).filter((x): x is string => !!x))].slice(0, 20) : [];
  return list.length ? list : undefined;
};

function notesFile(s: Pick<Session, "root" | "id">): string {
  return join(resolve(s.root), ".inspa", "session-notes", `${s.id}.json`);
}

/** The session's notes, in marker order. Missing/unreadable file → none. */
export async function listNotes(s: Pick<Session, "root" | "id">): Promise<DesignerNote[]> {
  try {
    const v: unknown = JSON.parse(await readFile(notesFile(s), "utf8"));
    const list = Array.isArray(v) ? v : Array.isArray((v as { notes?: unknown })?.notes) ? (v as { notes: unknown[] }).notes : [];
    return (list as DesignerNote[]).filter((x) => x && typeof x.id === "string" && typeof x.text === "string").sort((a, b) => a.n - b.n);
  } catch {
    return [];
  }
}

async function saveNotes(s: Pick<Session, "root" | "id">, notes: DesignerNote[]): Promise<void> {
  await ensureScratchDir(s.root);
  const file = notesFile(s);
  await mkdir(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ notes }, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

function cleanText(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new NoteError("A note needs some text.");
  return text.trim().slice(0, MAX_TEXT);
}

/** A note about a whole page or a drawing has no place in the code. */
const isWhole = (src: string): boolean => /^(frame|layer):[^\s:]+$/.test(src);

function cleanSrc(src: unknown): string {
  if (typeof src !== "string" || !(isWhole(src) || /^[^\s:][^:]*:\d+(:\d+)?$/.test(src)))
    throw new NoteError("Click the part of the page this is about, then add the comment.");
  return src;
}

/** Pin a new note to an element. */
export async function addNote(s: Pick<Session, "root" | "id">, input: NoteInput): Promise<DesignerNote> {
  const notes = await listNotes(s);
  if (notes.length >= MAX_NOTES) throw new NoteError(`A session holds at most ${MAX_NOTES} notes.`);
  const note: DesignerNote = {
    id: randomBytes(6).toString("hex"),
    n: notes.reduce((m, x) => Math.max(m, x.n), 0) + 1,
    src: cleanSrc(input.src),
    ...(typeof input.component === "string" && input.component.trim() ? { component: input.component.trim().slice(0, 120) } : {}),
    ...(Number.isInteger(input.nth) && input.nth! > 0 && input.nth! < 100000 ? { nth: input.nth! } : {}),
    ...(typeof input.route === "string" && input.route ? { route: input.route.slice(0, 500) } : {}),
    text: cleanText(input.text),
    ...(cleanName(input.author) ? { author: cleanName(input.author)! } : {}),
    ...(cleanMentions(input.mentions) ? { mentions: cleanMentions(input.mentions)! } : {}),
    at: new Date().toISOString(),
  };
  await saveNotes(s, [...notes, note]);
  return note;
}

/** Add a reply to a pin's thread (PP-6). */
export async function replyNote(
  s: Pick<Session, "root" | "id">,
  id: string,
  input: { text: string; author?: string; mentions?: string[] },
): Promise<DesignerNote> {
  const notes = await listNotes(s);
  const note = notes.find((x) => x.id === id);
  if (!note) throw new NoteError(`No note ${id} in this session.`);
  if ((note.replies?.length ?? 0) >= MAX_REPLIES) throw new NoteError(`A thread holds at most ${MAX_REPLIES} replies.`);
  const mentions = cleanMentions(input.mentions);
  note.replies = [
    ...(note.replies ?? []),
    {
      id: randomBytes(6).toString("hex"),
      author: cleanName(input.author) ?? "Someone",
      text: cleanText(input.text),
      ...(mentions ? { mentions } : {}),
      at: new Date().toISOString(),
    },
  ];
  note.updatedAt = new Date().toISOString();
  await saveNotes(s, notes);
  return note;
}

/** Change a note's text (or move it to another element). Throws NoteError when it's missing. */
export async function updateNote(
  s: Pick<Session, "root" | "id">,
  id: string,
  patch: { text?: string; src?: string; component?: string; resolved?: boolean; resolvedBy?: string; sent?: boolean },
): Promise<DesignerNote> {
  const notes = await listNotes(s);
  const note = notes.find((x) => x.id === id);
  if (!note) throw new NoteError(`No note ${id} in this session.`);
  if (patch.text !== undefined) note.text = cleanText(patch.text);
  if (patch.src !== undefined) {
    note.src = cleanSrc(patch.src);
    delete note.detached;
  }
  if (patch.component !== undefined) note.component = patch.component.trim().slice(0, 120) || undefined;
  if (patch.sent === true) note.sent = true;
  if (patch.resolved !== undefined) {
    if (typeof patch.resolved !== "boolean") throw new NoteError("resolved must be true or false.");
    if (patch.resolved) {
      note.resolved = true;
      if (cleanName(patch.resolvedBy)) note.resolvedBy = cleanName(patch.resolvedBy)!;
    } else {
      delete note.resolved;
      delete note.resolvedBy;
    }
  }
  note.updatedAt = new Date().toISOString();
  await saveNotes(s, notes);
  return note;
}

/** Delete a note. Returns false when there was no such note. */
export async function deleteNote(s: Pick<Session, "root" | "id">, id: string): Promise<boolean> {
  const notes = await listNotes(s);
  const left = notes.filter((x) => x.id !== id);
  if (left.length === notes.length) return false;
  await saveNotes(s, left);
  return true;
}

/** True when an element stamped `present` is the note's element (`file:line` matches any column). */
function matches(noteSrc: string, present: string): boolean {
  if (noteSrc === present) return true;
  return !/:\d+:\d+$/.test(noteSrc) && present.startsWith(`${noteSrc}:`);
}

/**
 * Mark notes detached (or attached again) from the `data-inspa-src` values on the page
 * now. Only notes made on `route` are judged when it's given (other pages aren't on screen).
 * Detached notes keep their last `src`; nothing is deleted. Returns the updated list.
 */
export function markDetached(notes: DesignerNote[], present: Iterable<string>, route?: string): DesignerNote[] {
  const srcs = [...present];
  return notes.map((note) => {
    if (isWhole(note.src) || (route !== undefined && note.route !== undefined && note.route !== route)) return note;
    const there = srcs.some((p) => matches(note.src, p));
    const { detached: _d, ...rest } = note;
    return there ? rest : { ...rest, detached: true };
  });
}

/** {@link markDetached} on the stored notes, saved when anything changed. */
export async function syncNotes(s: Pick<Session, "root" | "id">, present: Iterable<string>, route?: string): Promise<DesignerNote[]> {
  const notes = await listNotes(s);
  const next = markDetached(notes, present, route);
  if (next.some((x, i) => !!x.detached !== !!notes[i]!.detached)) await saveNotes(s, next);
  return next;
}

/** `src/Table.tsx:42:5` → `src/Table.tsx:42` (the PR shows file:line). */
export function noteLocation(src: string): string {
  return src.replace(/:(\d+):\d+$/, ":$1");
}

const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();

/** The PR body's "Designer notes" section; empty when there are no notes. */
export function designerNotesSection(all: Pick<DesignerNote, "n" | "src" | "component" | "route" | "text" | "detached" | "resolved">[]): string[] {
  // A note resolved in Review (Ink v8) is done: the engineer doesn't need it.
  const notes = all.filter((n) => !n.resolved);
  if (!notes.length) return [];
  const lines = ["## Designer notes", ""];
  const esc = (t: string) => t.replace(/\|/g, "\\|");
  lines.push("| # | Element | Where | Note |", "| --- | --- | --- | --- |");
  for (const note of notes) {
    const where = isWhole(note.src)
      ? note.route
        ? `\`${note.route}\``
        : "On the canvas"
      : `\`${noteLocation(note.src)}\`${note.detached ? " (detached)" : ""}`;
    lines.push(`| ${note.n} | ${note.component ? esc(oneLine(note.component)) : "_element_"} | ${where} | ${esc(oneLine(note.text))} |`);
  }
  lines.push("");
  return lines;
}

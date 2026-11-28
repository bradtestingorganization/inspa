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
  /** `data-inspa-src` of the element: repo-relative `file:line:col` (or `file:line`). */
  src: string;
  /** Component name, when known. */
  component?: string;
  /** App route the note was made on. */
  route?: string;
  text: string;
  /** True when the element is no longer on the page; `src` is its last known location. */
  detached?: boolean;
  /** Resolved in Review (Ink v8): kept, greyed, and left out of the handoff's notes. */
  resolved?: boolean;
  at: string;
  updatedAt?: string;
}

export interface NoteInput {
  src: string;
  component?: string;
  route?: string;
  text: string;
}

export class NoteError extends Error {}

const MAX_TEXT = 2000;
const MAX_NOTES = 200;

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

function cleanSrc(src: unknown): string {
  if (typeof src !== "string" || !/^[^\s:][^:]*:\d+(:\d+)?$/.test(src)) throw new NoteError("Pick an element first (its data-inspa-src, file:line[:col]).");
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
    ...(typeof input.route === "string" && input.route ? { route: input.route.slice(0, 500) } : {}),
    text: cleanText(input.text),
    at: new Date().toISOString(),
  };
  await saveNotes(s, [...notes, note]);
  return note;
}

/** Change a note's text (or move it to another element). Throws NoteError when it's missing. */
export async function updateNote(
  s: Pick<Session, "root" | "id">,
  id: string,
  patch: { text?: string; src?: string; component?: string; resolved?: boolean },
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
  if (patch.resolved !== undefined) {
    if (typeof patch.resolved !== "boolean") throw new NoteError("resolved must be true or false.");
    if (patch.resolved) note.resolved = true;
    else delete note.resolved;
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
    if (route !== undefined && note.route !== undefined && note.route !== route) return note;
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
export function designerNotesSection(all: Pick<DesignerNote, "n" | "src" | "component" | "text" | "detached" | "resolved">[]): string[] {
  // A note resolved in Review (Ink v8) is done: the engineer doesn't need it.
  const notes = all.filter((n) => !n.resolved);
  if (!notes.length) return [];
  const lines = ["## Designer notes", ""];
  const esc = (t: string) => t.replace(/\|/g, "\\|");
  lines.push("| # | Element | Where | Note |", "| --- | --- | --- | --- |");
  for (const note of notes) {
    const where = `\`${noteLocation(note.src)}\`${note.detached ? " (detached)" : ""}`;
    lines.push(`| ${note.n} | ${note.component ? esc(oneLine(note.component)) : "_element_"} | ${where} | ${esc(oneLine(note.text))} |`);
  }
  lines.push("");
  return lines;
}

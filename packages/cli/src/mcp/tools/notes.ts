/**
 * MCP tool `get_comments` (#1077; was `get_notes`, renamed to the master doc's set in #143 with no alias kept,
 * its input schema from `@inspa/protocol`): the designer's session notes (comments), pinned to elements in
 * Inspa (#290), as tasks for the agent. Reads `.inspa/server.json` (like
 * `get_session`), GETs `/api/session/notes` (read-only: never POSTs) and answers plain
 * text, one line per note, newest first (highest marker number), at most `MAX_NOTES`.
 * Optional `src` keeps only the notes pinned to that `data-inspa-src`. Not running / no
 * notes is a plain text hint, not an error.
 */
import path from "node:path";
import { listNotes } from "@inspa/core";
import { readServerInfo } from "../../selection-api.js";
import { resumable } from "../../session-state.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, QUOTE_MAX } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";
import { NOT_RUNNING } from "./session.js";

export { NOT_RUNNING };
export const NO_NOTES = "The designer hasn't left any notes in Inspa for this session.";
export const MAX_NOTES = 50;
export const MAX_NOTE_CHARS = 300;

const FETCH_TIMEOUT_MS = 3000;

interface WireNote {
  id: string;
  n: number;
  src: string;
  component?: string;
  route?: string;
  text: string;
  detached?: boolean;
  resolved?: boolean;
}

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

const oneLine = (s: string, max = MAX_NOTE_CHARS) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function parseNotes(v: unknown): WireNote[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is WireNote => !!x && typeof x === "object" && typeof (x as WireNote).text === "string" && typeof (x as WireNote).src === "string");
}

export function noteLine(note: WireNote): string {
  // A note about a whole page or a drawing (`frame:s2`, `layer:l1`) has no place in the code.
  const src = /^(frame|layer):/.test(note.src) ? (note.src.startsWith("frame:") ? "the whole page" : "a drawing") : clip(note.src, QUOTE_MAX);
  const where = [
    note.component ? `${clip(note.component, QUOTE_MAX)}${src.includes(":") ? " at " : ", "}${src}` : src,
    note.route ? `route ${clip(note.route, QUOTE_MAX)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  let line = `${typeof note.n === "number" ? `#${note.n}` : "-"} ${oneLine(note.text)} (${where})`;
  if (note.resolved) line += " [resolved]";
  if (note.detached) line += " [element no longer on the page]";
  return line;
}

export function formatNotes(notes: WireNote[], src?: string): string {
  const sorted = [...notes].sort((a, b) => (b.n ?? 0) - (a.n ?? 0));
  const shown = sorted.slice(0, MAX_NOTES);
  const head = src ? `Designer notes pinned to ${clip(src, QUOTE_MAX)} (${notes.length}), newest first:` : `Designer notes (${notes.length}), newest first:`;
  const lines = [head, ...shown.map(noteLine)];
  if (sorted.length > shown.length) lines.push(`… ${sorted.length - shown.length} older note(s) not shown (cap ${MAX_NOTES}).`);
  return lines.join("\n");
}

/** The project a design's folder (core `session/designs.ts`) belongs to; undefined for a project itself. */
const projectOfDesign = (root: string) => /^(.+)[\\/]\.inspa[\\/]worktrees[\\/]designs[\\/][^\\/]+$/.exec(path.resolve(root))?.[1];

/**
 * The comments on the app a design started from. Read from where they are kept: while a design is open, the project's
 * own Inspa answers for the design.
 */
async function notesOnApp(project: string): Promise<WireNote[]> {
  const session = await resumable(project).catch(() => undefined);
  return session ? parseNotes(await listNotes(session)) : [];
}

/** The comments in the Inspa serving `root`, or null when none answers. */
async function notesAt(root: string): Promise<WireNote[] | null> {
  const info = readServerInfo(root);
  if (!info) return null;
  try {
    const res = await fetch(new URL("/api/session/notes", info.url), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.status !== 200) return null;
    return parseNotes(((await res.json().catch(() => ({}))) as { notes?: unknown } | null)?.notes);
  } catch {
    return null; // not reachable: a stale server.json
  }
}

/** The comments still open in `root`'s Inspa, and for a design in the project's too: newest first, one line each. */
export async function openComments(root: string): Promise<string[]> {
  const project = projectOfDesign(root);
  const lists = await Promise.all([notesAt(root), project ? notesOnApp(project) : null]);
  return lists
    .flatMap((l) => (l ?? []).filter((n) => !n.resolved).sort((a, b) => b.n - a.n))
    .slice(0, MAX_NOTES)
    .map(noteLine);
}

export const tool: McpTool = protocolTool({
  name: "get_comments",
  description:
    "Get the comments (notes) the designer left in Inspa, each pinned to a UI element (its `data-inspa-src` file:line:col, " +
    "component and route), newest first. Treat them as tasks or constraints from the designer: call it when asked to " +
    '"do what the designer noted" or before changing UI they have been reviewing. Pass `src` to only get the notes ' +
    "pinned to one element. Read-only. Says so in plain text when Inspa isn't running or there are no notes.",
  async run(args, ctx) {
    const src = args.src;
    if (src !== undefined && !src.trim()) {
      return fail("`src` must be a non-empty data-inspa-src string (file:line:col).");
    }
    const all = await notesAt(ctx.root);
    if (!all) return text(NOT_RUNNING);
    const want = typeof src === "string" ? src.trim() : undefined;
    const notes = want ? all.filter((n) => n.src === want) : all;
    // A design starts with no comments of its own: the ones it is to act on may have been left on the app it started from.
    const project = projectOfDesign(ctx.root);
    const onApp = project ? (await notesOnApp(project)).filter((n) => !n.resolved && (!want || n.src === want)) : [];
    const app = onApp.length ? [`Left on the original app, before this design:\n${onApp.slice(0, MAX_NOTES).map(noteLine).join("\n")}`] : [];
    if (notes.length) return text([formatNotes(notes, want), ...app].join("\n\n"));
    if (app.length) return text(app[0]!);
    return text(want && all.length ? `No designer notes pinned to ${clip(want, QUOTE_MAX)} (${all.length} note(s) elsewhere).` : NO_NOTES);
  },
});

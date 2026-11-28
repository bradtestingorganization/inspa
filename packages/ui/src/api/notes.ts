// Designer notes pinned to elements (`/api/session/notes*`).
import type { Http } from "./http.js";

/** A designer note pinned to an element (#290), as `GET /api/session/notes` lists it. */
export interface DesignerNoteInfo {
  id: string;
  n: number;
  src: string;
  component?: string;
  route?: string;
  text: string;
  detached?: boolean;
  /** Resolved in Review (Ink v8). */
  resolved?: boolean;
}

/** A new designer note (#299): the element's `data-inspa-src`, its component and the page it is on. */
export interface NoteRequest {
  src: string;
  text: string;
  component?: string;
  route?: string;
}

export function parseNotes(v: unknown): DesignerNoteInfo[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (x): x is DesignerNoteInfo =>
      !!x && typeof x === "object" && typeof (x as DesignerNoteInfo).id === "string" && typeof (x as DesignerNoteInfo).text === "string" && typeof (x as DesignerNoteInfo).src === "string",
  );
}

export interface NotesApi {
  /** Designer notes pinned to elements (#290): `GET /api/session/notes`. */
  listNotes?(): Promise<DesignerNoteInfo[]>;
  /** Designer notes (#299): pin a note to an element (`POST /api/session/notes`); resolves with all notes. */
  addNote?(req: NoteRequest): Promise<DesignerNoteInfo[]>;
  /** Designer notes (#299): change a note's text (`POST /api/session/notes/update`); resolves with all notes. */
  updateNote?(id: string, text: string): Promise<DesignerNoteInfo[]>;
  /** Review (Ink v8): resolve a note, or reopen it (`POST /api/session/notes/update { id, resolved }`). */
  resolveNote?(id: string, resolved: boolean): Promise<DesignerNoteInfo[]>;
  /** Designer notes (#299): delete a note (`POST /api/session/notes/delete`); resolves with the notes left. */
  deleteNote?(id: string): Promise<DesignerNoteInfo[]>;
  /** Designer notes (#299): the page's `data-inspa-src` values → detached state (`POST /api/session/notes/sync`). */
  syncNotes?(present: string[], route?: string): Promise<DesignerNoteInfo[]>;
}

export function notesApi({ call, postJson }: Http): NotesApi {
  return {
    async listNotes() {
      const body = await call<{ notes?: unknown }>("/api/session/notes");
      return parseNotes(body.notes);
    },
    async addNote(req) {
      return parseNotes((await postJson<{ notes?: unknown }>("/api/session/notes", req)).notes);
    },
    async updateNote(id, text) {
      return parseNotes((await postJson<{ notes?: unknown }>("/api/session/notes/update", { id, text })).notes);
    },
    async resolveNote(id, resolved) {
      return parseNotes((await postJson<{ notes?: unknown }>("/api/session/notes/update", { id, resolved })).notes);
    },
    async deleteNote(id) {
      return parseNotes((await postJson<{ notes?: unknown }>("/api/session/notes/delete", { id })).notes);
    },
    async syncNotes(present, route) {
      return parseNotes((await postJson<{ notes?: unknown }>("/api/session/notes/sync", { present, ...(route !== undefined ? { route } : {}) })).notes);
    },
  };
}

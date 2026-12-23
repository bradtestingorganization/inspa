/**
 * The daemon's comment and review endpoints, as the people area uses them (master doc › E13 People): pins with their
 * threads (`/api/session/notes*`), @agent asks (`/api/session/asks*`) and guest runs waiting for the host
 * (`/api/guest/runs`, `/api/runs/approve|reject`). Plain fetches on the page's own origin; every call rejects with the
 * daemon's own words.
 */
import type { PinNote, ProposedRun } from "../panels/commands.js";

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `${path} answered ${r.status}`);
  return j;
}

const notesOf = (v: { notes?: PinNote[] }): PinNote[] => (Array.isArray(v.notes) ? v.notes : []);

export interface NotesAnswer {
  notes: PinNote[];
  /** The local author's name (git's user.name), when there is one. */
  you: string | null;
}

/** A guest's run waiting for the host (PP-8). */
export interface GuestRun {
  id: string;
  state: "waiting" | "running";
  person: string;
  prompt: string;
  at: string;
}

export const peopleApi = {
  async notes(): Promise<NotesAnswer> {
    const v = await call<{ notes?: PinNote[]; you?: string | null }>("/api/session/notes");
    return { notes: notesOf(v), you: v.you ?? null };
  },
  async addNote(req: {
    src: string;
    nth?: number;
    text: string;
    component?: string;
    route?: string;
    author?: string;
    mentions?: string[];
  }): Promise<PinNote[]> {
    return notesOf(await call("/api/session/notes", req));
  },
  async reply(id: string, text: string, author?: string, mentions?: string[]): Promise<PinNote[]> {
    return notesOf(await call("/api/session/notes/reply", { id, text, ...(author ? { author } : {}), ...(mentions?.length ? { mentions } : {}) }));
  },
  async resolve(id: string, resolved: boolean, by?: string): Promise<PinNote[]> {
    return notesOf(await call("/api/session/notes/update", { id, resolved, ...(by ? { resolvedBy: by } : {}) }));
  },
  async sent(id: string): Promise<PinNote[]> {
    return notesOf(await call("/api/session/notes/update", { id, sent: true }));
  },
  async remove(id: string): Promise<PinNote[]> {
    return notesOf(await call("/api/session/notes/delete", { id }));
  },
  async asks(): Promise<ProposedRun[]> {
    const v = await call<{ asks?: ProposedRun[] }>("/api/session/asks");
    return Array.isArray(v.asks) ? v.asks : [];
  },
  async ask(req: { from: string; role?: string; text: string; noteId?: string; src?: string; component?: string; route?: string }): Promise<void> {
    await call("/api/session/asks", req);
  },
  async decide(id: string, status: "ran" | "declined", reason?: string, by?: string): Promise<void> {
    await call("/api/session/asks/decide", { id, status, ...(reason ? { reason } : {}), ...(by ? { by } : {}) });
  },
  async guestRuns(): Promise<GuestRun[]> {
    const v = await call<{ runs?: GuestRun[] }>("/api/guest/runs");
    return Array.isArray(v.runs) ? v.runs : [];
  },
  async approveRun(id: string, allow: boolean): Promise<void> {
    await call(allow ? "/api/runs/approve" : "/api/runs/reject", { id });
  },
};

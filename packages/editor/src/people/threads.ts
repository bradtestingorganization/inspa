/**
 * The pins and their threads, shared by the canvas (pins, the thread popover) and the Comments panel (master doc › E13
 * People, PP-5 to PP-7). One store per page: the daemon's notes, who you are in them, the open thread and the
 * @agent asks waiting for an editor. Every write answers with the notes as the daemon now has them.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { PinNote, ProposedRun } from "../panels/commands.js";
import { peopleApi } from "./api.js";

const POLL_MS = 4000;

interface ThreadsState {
  status: "loading" | "ready" | "error" | "none";
  message: string;
  notes: PinNote[];
  asks: ProposedRun[];
  /** Your name in the notes (git's user.name locally; the room's name in Cloud, set by `useYou`). */
  you: string;
  /** The thread that is open on the canvas. */
  open: string | null;
  openThread: (id: string | null) => void;
  load: () => Promise<void>;
  set: (notes: PinNote[]) => void;
}

export const useThreads = create<ThreadsState>((set, get) => ({
  status: "loading",
  message: "",
  notes: [],
  asks: [],
  you: "You",
  open: null,
  openThread: (open) => set({ open }),
  set: (notes) => set({ notes, status: "ready" }),
  async load() {
    try {
      const [a, asks] = await Promise.all([peopleApi.notes(), peopleApi.asks().catch(() => get().asks)]);
      set((s) => ({ notes: a.notes, asks, status: "ready", you: a.you ?? s.you }));
    } catch (e) {
      // A page with no daemon behind it has no comments; a failed refresh keeps what it had.
      set((s) => (s.status === "ready" ? s : { status: "error", message: e instanceof Error ? e.message : String(e) }));
    }
  },
}));

/** Keeps the store fresh while a component that shows it is mounted: on mount, on focus and every few seconds. */
export function useThreadsFeed(): void {
  useEffect(() => {
    const load = () => void useThreads.getState().load();
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, []);
}

/** The author names in the threads, for the @ list. */
export function authorsOf(notes: readonly PinNote[]): string[] {
  return [...new Set(notes.flatMap((n) => [n.author, ...(n.replies ?? []).map((r) => r.author)]).filter((a): a is string => !!a))];
}

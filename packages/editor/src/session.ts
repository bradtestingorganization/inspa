/**
 * The session store (docs/architecture.md, "The editor's three stores"): a read-only mirror of what the daemon knows
 * about this project: its name, whether its app is running, the session's steps, who else is here and what Hand off
 * would send. The editor only reads it, in slices (`useSession(s => s.cur)`), and never writes it: the host feeds it
 * from the daemon (`mirror`), and a change reaches it only as the daemon's next state. Until the protocol client lands
 * (#18) the host in @inspa/ui feeds it from the local API; then the events on the socket do.
 */
import { createStore, type StoreApi } from "zustand/vanilla";

/** Whether the project's app is up: running (frames can load), starting, stopped, or none configured. */
export type AppState = "running" | "starting" | "stopped" | "none";

/** One step of the session's history: a change a person or an agent made, as one commit on the session's ref. */
export interface Step {
  /** 1-based, in the order the steps were made. */
  n: number;
  /** What the step did, in a line ("Overdue pill uses danger"). */
  label: string;
  /** Who made it: a person's name or an agent's ("Claude Code"). */
  author?: string;
  /** The app route it was made on. */
  route?: string;
}

/** A person in the room. `color` is their place in the kit's fixed set (--person-1..4). */
export interface Person {
  id: string;
  name: string;
  color?: 1 | 2 | 3 | 4;
}

export interface SessionData {
  /** The project's name (the first thing on the project island). Null until the daemon says. */
  project: string | null;
  /** The current session's name, if it has one. */
  session: string | null;
  app: { state: AppState; url: string | null };
  /** The session's steps, oldest first. */
  steps: readonly Step[];
  /** The step the files are at: steps after it are undone (redo brings them back). */
  cur: number;
  /** You, when the room knows you (signed in to inspa Cloud). */
  you: Person | null;
  /** Everyone else here, in the order they came. */
  people: readonly Person[];
  /** What Hand off would send: how many changes are ready, and whether a hand-off can start at all. */
  handoff: { ready: number; available: boolean };
  /** The agent, for the mark: still when idle, the spiral turns while it works. */
  agent: "idle" | "working";
}

export interface SessionState extends SessionData {
  /** The host's feed: what the daemon now says. Fields left out keep their value; the same values change nothing. */
  mirror: (next: Partial<SessionData>) => void;
}

export const SESSION_EMPTY: SessionData = {
  project: null,
  session: null,
  app: { state: "starting", url: null },
  steps: [],
  cur: 0,
  you: null,
  people: [],
  handoff: { ready: 0, available: false },
  agent: "idle",
};

export type SessionStore = StoreApi<SessionState>;

export function createSessionStore(init: Partial<SessionData> = {}): SessionStore {
  return createStore<SessionState>((set) => ({
    ...SESSION_EMPTY,
    ...init,
    mirror: (next) =>
      set((s) => {
        const changed: Partial<SessionData> = {};
        for (const key of Object.keys(next) as Array<keyof SessionData>) {
          const value = next[key];
          if (value === undefined || same(value, s[key])) continue;
          (changed as Record<string, unknown>)[key] = value;
        }
        return Object.keys(changed).length ? changed : s;
      }),
  }));
}

/** Equal for the mirror's purposes: the same value, or plain data with the same JSON (a poll that found nothing new). */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The step counter's words: "No steps", "1 step", "12 steps". Counts the steps the files are at (undone ones are not). */
export function stepsLabel(cur: number): string {
  if (cur <= 0) return "No steps";
  return cur === 1 ? "1 step" : `${cur} steps`;
}

/** History's count: the steps the files are at, and how many after them are undone ("2 steps · 1 undone"). */
export function historyLabel(cur: number, total: number): string {
  const undone = Math.max(0, total - Math.max(0, cur));
  return undone ? `${stepsLabel(cur)} · ${undone} undone` : stepsLabel(cur);
}

/** The project island's running state, in a word. */
export function appStateLabel(state: AppState): string {
  switch (state) {
    case "running":
      return "Running";
    case "starting":
      return "Starting";
    case "stopped":
      return "Stopped";
    default:
      return "No app";
  }
}

/** Two letters for an avatar: "Maya Chen" → "MC", "dev" → "DE". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return ([...words[0]!][0]! + [...words[words.length - 1]!][0]!).toUpperCase();
  return [...(words[0] ?? "")].slice(0, 2).join("").toUpperCase();
}

/** A person's colour in the kit's fixed set: their own, else the next in order. */
export function personColor(p: Person, index: number): 1 | 2 | 3 | 4 {
  return p.color ?? (((index % 4) + 1) as 1 | 2 | 3 | 4);
}

/**
 * The session store (docs/architecture.md, "The editor's three stores"): a read-only mirror of what the daemon knows
 * about this project: its name, whether its app is running, the session's steps, who else is here and what Hand off
 * would send. The editor only reads it, in slices (`useSession(s => s.cur)`), and never writes it: the host feeds it
 * from the daemon (`mirror`), and a change reaches it only as the daemon's next state. Until the protocol client lands
 * (#18) the host in @inspa/ui feeds it from the local API; then the events on the socket do.
 */
import type { StepCheck } from "@inspa/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { BannerSignals } from "./surfaces/banners.js";

/**
 * The app status chip's seven states (master doc › E07 Islands, SH-10), plus `none` (no app configured):
 * running (frames can load), starting, reloading (a hot reload in flight), broken (the build fails), stopped,
 * preview (a deployed URL plus the repo: edits show after the next deploy) and relay-lost (a Cloud relay reconnecting).
 * `disconnected` (#1432): inspa itself is gone (its daemon doesn't answer), so nothing about the app is known.
 */
export type AppState = "running" | "starting" | "reloading" | "broken" | "stopped" | "preview" | "relay-lost" | "disconnected" | "none";

/**
 * The open file's fact (master doc › Decisions › "Files, not modes"; E14 SY-3): a `draft` (no repo linked) or a `repo`
 * file. The host reports it; nobody picks it. With the person's "I ship code" setting it gives the file's depth
 * (`fileDepth`), which the parts show or hide by.
 */
export type Depth = "draft" | "repo";

/** A file's depth: a draft, a repo file, or a repo file with "I ship code" on (git words, Open pull request, Push). */
export type FileDepth = "draft" | "repo" | "repo+code";

/** The depth of a file from its two facts: linked to a repo or not, and the person's "I ship code" setting. */
export function fileDepth(depth: Depth, shipCode: boolean): FileDepth {
  return depth === "draft" ? "draft" : shipCode ? "repo+code" : "repo";
}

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
  /**
   * What made it, as the daemon records it: "prompt" (an agent run), "pick" (an option picked), "revert", or a direct
   * edit ("inspector", "text", "move", "tokens", "manual"...). History (C11) draws prompts as turns and the rest as
   * their own entries. A run's steps (same `runId`, #879) are one turn.
   */
  kind?: string;
  /** The prompt a person sent, for a prompt step. */
  prompt?: string;
  /** The agent's one-line summary of what it did. */
  summary?: string;
  /** The element it was made on: its component's name and where it is written (`src/App.tsx:12:5`). */
  component?: string;
  src?: string;
  /** The files it changed (repo files only; a draft has none worth showing). */
  files?: readonly string[];
  /** When it was made (ms since the epoch). */
  at?: number;
  /** The model or agent that made it ("Claude Code", "opus"), for an agent's step. */
  agent?: string;
  /** What the run cost in dollars, when the agent reported it. */
  cost?: number;
  /** A typed request inspa wrote itself, with no agent. */
  direct?: boolean;
  /** The run (edit job) that made it (#879): a run's steps are one prompt turn in History (C11). */
  runId?: string;
  /** The check pass the step landed with (RN-11), whose on-system score History and Send to dev show (RN-12). */
  check?: StepCheck;
  /** A revert step (#879): the earlier steps it took back. History's ⌘Z walks past them to the turn before. */
  reverts?: readonly number[];
}

/** A person (or an agent) in the room. `color` is their place in the kit's fixed set (--person-1..8, in the order they join). */
export interface Person {
  id: string;
  name: string;
  color?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Their role here ("Editor", "Reviewer"), for the hover line. */
  role?: string;
  /** What they're on ("Invoices"), for the hover line. */
  on?: string;
  /** An agent; drawn as the spark avatar while it works. */
  agent?: boolean;
  working?: boolean;
  /** When they last did something (ms since the epoch): idle, at 60%, after five minutes. */
  lastActive?: number;
  /** Their pointer on the canvas, in canvas px, and whether they are on the canvas (not inside one screen). */
  cursor?: { x: number; y: number } | null;
  /** The screen (app route) they are on, and the element they have selected there (PP-3). */
  route?: string | null;
  focus?: { src: string; label?: string } | null;
}

/** The project popover's facts (SH-9). A fact the session doesn't have is null and reads "not found". */
export interface ProjectFacts {
  framework: string | null;
  styling: string | null;
  tokens: string | null;
  agent: string | null;
  devServer: string | null;
  screens: string | null;
}

/** The session chip's git facts (SH-11). */
export interface Branch {
  /** The git branch the session's files are on ("invoices-polish"), what the branch chip reads (V3-05). */
  name?: string | null;
  /** Where the session started ("main @ a1c3f9e"). */
  from: string | null;
  /** How many commits main is ahead of the session. */
  behind: number;
  /** The session conflicts with main (the chip turns amber). */
  conflict: boolean;
}

/**
 * The client this project runs under (#278, master doc › PANEL-Actions P2-4): a freelancer's or agency's client whose
 * agent settings and house rules take the place of the project's own. Never a key: keys stay with the daemon.
 */
export interface ClientInfo {
  name: string;
  /** The agent its runs use ("claude · opus"), when the client sets one. */
  agent?: string;
  /** One line about its house rules, when it has any. */
  rules?: string;
}

/** A project the project popover can switch to. */
export interface RecentProject {
  id: string;
  name: string;
  /** What it is, on the right ("HTML/CSS", "preview"). */
  kind?: string;
}

export interface SessionData {
  /** The project's name (the first thing on the project island). Null until the daemon says. */
  project: string | null;
  /** The current session's name (its branch), if it has one. */
  session: string | null;
  /** The app, and since when it is in that state (ms since the epoch), for Reloading's 400 ms. */
  app: {
    state: AppState;
    url: string | null;
    since?: number;
    preview?: string;
    /** Whether inspa started the app's dev server, so Restart app can start it again (#1432, `app.status`). */
    managed?: boolean;
  };
  facts: ProjectFacts;
  /** The client this project runs under, in front of its name on the island and in its popover; null when none. */
  client: ClientInfo | null;
  branch: Branch;
  recent: readonly RecentProject[];
  /** The session's steps, oldest first. */
  steps: readonly Step[];
  /** The step the files are at: steps after it are undone (redo brings them back). */
  cur: number;
  /** You, when the room knows you (signed in to inspa Cloud). */
  you: Person | null;
  /** Everyone else here, people and agents, in the order they came. */
  people: readonly Person[];
  /** What Hand off would send: how many changes are ready, whether one carries a Behaviour change, and whether a
   * hand-off can start at all. */
  handoff: { ready: number; available: boolean; behaviour?: boolean };
  /** Any agent in this session, for the mark: ink at rest, the spiral winds while one works. */
  agent: "idle" | "working";
  /** What the top-centre banner says is true now (E12 SF-6): build broken, relay lost, following, update ready. */
  banners?: BannerSignals;
  /** The id of the person you follow (PP-4): the camera goes where their pointer goes. Esc stops. */
  following?: string | null;
}

export interface SessionState extends SessionData {
  /** The host's feed: what the daemon now says. Fields left out keep their value; the same values change nothing. */
  mirror: (next: Partial<SessionData>) => void;
}

export const SESSION_EMPTY: SessionData = {
  project: null,
  session: null,
  app: { state: "starting", url: null },
  facts: { framework: null, styling: null, tokens: null, agent: null, devServer: null, screens: null },
  client: null,
  branch: { from: null, behind: 0, conflict: false },
  recent: [],
  steps: [],
  cur: 0,
  you: null,
  people: [],
  handoff: { ready: 0, available: false },
  agent: "idle",
};

export type SessionStore = StoreApi<SessionState>;

/**
 * The session store's reading half: what components get (`useSessionApi`). The mirror is read-only to them: only the
 * host writes it (`mirror`); a component that wants something changed sends a command (`EditorCommands`), and the
 * host mirrors the daemon's answer (#16).
 */
export type SessionReader = Pick<StoreApi<SessionData>, "getState" | "getInitialState" | "subscribe">;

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

/** How the status chip is drawn: live green, quiet fill, selection blue, danger, warning. */
export type StatusTone = "live" | "off" | "sel" | "err" | "warn";

/** A hot reload shorter than this shows nothing: Reloading appears only after it (SH-10). */
export const RELOAD_SHOW_MS = 400;

export interface AppStatus {
  /** The state the chip shows (a quick reload shows as running). */
  state: AppState;
  label: string;
  tone: StatusTone;
  /** The hover line, when the state has one. */
  hint?: string;
}

/**
 * The app status chip (SH-10) for an app state, in Pro words or in Simple ones ("Ready", "Starting", "Something
 * broke", "Paused"). A reload under 400 ms still reads Running, so a quick HMR never flickers the chip.
 */
export function appStatus(app: SessionData["app"], depth: Depth = "repo", now: number = Date.now()): AppStatus {
  const simple = depth === "draft";
  const age = app.since === undefined ? 0 : Math.max(0, now - app.since);
  const ready: AppStatus = { state: "running", label: simple ? "Ready" : "Running", tone: "live" };
  switch (app.state) {
    case "running":
      return ready;
    case "reloading":
      if (age <= RELOAD_SHOW_MS) return ready;
      return simple ? ready : { state: "reloading", label: "Reloading", tone: "sel" };
    case "starting":
      // V3-05: "Starting" with its turning ring, no clock (the chip morphs to its new width; a ticking label would
      // re-morph it every second).
      return { state: "starting", label: "Starting", tone: "warn" };
    case "broken":
      return { state: "broken", label: simple ? "Something broke" : "Build broken", tone: "err" };
    case "stopped":
      // V3-05: App stopped is a button that opens the log ("App stopped, show why").
      return { state: "stopped", label: simple ? "Paused" : "App stopped", tone: "err" };
    case "preview":
      return { state: "preview", label: simple ? "Ready" : `Preview · ${app.preview ?? "deploy"}`, tone: "off", hint: "Edits show after deploy" };
    case "relay-lost":
      return { state: "relay-lost", label: simple ? "Paused" : "Relay lost · reconnecting", tone: "warn" };
    case "disconnected":
      // #1432: inspa itself stopped (its daemon doesn't answer); the island must not keep saying Running.
      return { state: "disconnected", label: "Disconnected", tone: "err", hint: "inspa stopped. Start it again in your terminal" };
    default:
      return { state: "none", label: simple ? "Paused" : "No app", tone: "off" };
  }
}

/** The project island's running state, in Pro words. */
export function appStateLabel(state: AppState): string {
  return appStatus({ state, url: null }).label;
}

/** Presence draws at most this many avatars; the rest fold into one "+n" (SH-14). */
export const MAX_AVATARS = 3;

/** Idle after this long without activity (SH-14). */
export const IDLE_MS = 5 * 60 * 1000;

/** The avatars presence draws, and how many fold into "+n". */
export function presence<T>(everyone: readonly T[]): { shown: T[]; more: number } {
  const shown = everyone.slice(0, MAX_AVATARS);
  return { shown, more: everyone.length - shown.length };
}

/** A person's hover line: "Maya Chen · Editor · on Invoices", "Claude Code · working". */
export function personLine(p: Person, you = false): string {
  const role = p.agent ? (p.working ? "working" : "agent") : p.role;
  return [you ? `${p.name} (you)` : p.name, role, p.on ? `on ${p.on}` : null].filter(Boolean).join(" · ");
}

/** No activity for five minutes. */
export function isIdle(p: Person, now: number = Date.now()): boolean {
  return p.lastActive !== undefined && now - p.lastActive > IDLE_MS;
}

/** Two letters for an avatar: "Maya Chen" → "MC", "dev" → "DE". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return ([...words[0]!][0]! + [...words[words.length - 1]!][0]!).toUpperCase();
  return [...(words[0] ?? "")].slice(0, 2).join("").toUpperCase();
}

/** A person's colour in the kit's fixed set: their own, else the next in order. */
export function personColor(p: Person, index: number): 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 {
  return p.color ?? (((index % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
}

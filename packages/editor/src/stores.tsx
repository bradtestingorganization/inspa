/**
 * The editor's stores in React: one context carries the session, doc and view stores and the host's commands; the
 * hooks read each store in slices, so a component renders again only when what it reads changes. A selector returns
 * a value from the state or a primitive, never a new object per call.
 */
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import type { DocState, DocStore } from "./doc.js";
import type { SessionState, SessionStore } from "./session.js";
import type { ViewState, ViewStore } from "./view.js";

/**
 * What the editor asks the host to do. The editor holds no project state, so every change goes out as a command;
 * a command the host leaves out is shown but disabled (the slice that wires it is named on #312).
 */
export interface EditorCommands {
  /** The mark's menu: back to your projects (the launcher). */
  home?: () => void;
  /** The mark's menu: back to the classic editor (Settings › New editor off). */
  classic?: () => void;
  /** The mark's menu (SH-8): Connections, Settings, Keyboard shortcuts, What's new, Send feedback, Quit. */
  connections?: () => void;
  settings?: () => void;
  shortcuts?: () => void;
  whatsNew?: () => void;
  feedback?: () => void;
  quit?: () => void;
  /** The project popover (SH-9): switch to a recent project, open a folder. */
  switchProject?: (id: string) => void;
  openFolder?: () => void;
  /** The app status popover (SH-10): start a stopped app, restart the dev server, open it in a terminal. */
  startApp?: () => void;
  restartApp?: () => void;
  openTerminal?: () => void;
  /** The session popover (SH-11). Reset asks first. */
  catchUp?: () => void;
  forkSession?: () => void;
  renameSession?: () => void;
  switchSession?: () => void;
  resetToMain?: () => void;
  /** Presence (SH-14): follow someone (PP-4). */
  follow?: (id: string) => void;
  /** Share (SH-16). */
  invite?: (email: string) => void;
  sessionRules?: () => void;
  /** Share › Live link (FR-17): the running frames through the relay, while inspa is open. Resolves to the link. */
  liveLink?: () => Promise<string>;
  /** Share › Private link (FR-17): the snapshot kept by inspa Cloud behind sign-in. Cloud only. */
  privateLink?: () => void;
  /** Share › Snapshot link (FR-17): can this project publish one, and was the one-time public notice accepted. */
  shareSupport?: () => Promise<ShareSupport>;
  /** Share › Snapshot link: build a static copy of the frames and publish it on the project's GitHub Pages. */
  publishSnapshot?: (req: SnapshotRequest) => Promise<SnapshotResult>;
  copyPreviewUrl?: () => void;
  /** The people island: Share, when the host has its own surface for it (else the Share popover opens). */
  share?: () => void;
  /** The people island: Hand off (⌘⇧↵). The sheet is slice 7. */
  handOff?: () => void;
  /** The empty canvas (SH-6): Add a preview URL, Start a draft, Point at a route. */
  addPreviewUrl?: () => void;
  startDraft?: () => void;
  pointAtRoute?: () => void;
  /** Settings › Connections (C10): the agents, the cost caps, inspa's MCP server and the extensions. */
  loadConnections?: () => Promise<ConnectionsInfo>;
  /** Settings: save a change (a cost cap, the default agent). Resolves once it is saved. */
  saveSettings?: (patch: SettingsPatch) => Promise<void>;
  /** Settings › Connections › Extensions: open inspa/extensions/ in the file browser. */
  openExtensions?: () => void;
}

/** One agent inspa can drive (C10): Claude Code, Codex, Cursor. */
export interface AgentConnection {
  id: string;
  name: string;
  connected: boolean;
  /** What it does, one line ("Over MCP · runs your prompts by default"). */
  detail?: string;
  /** Today's spend in dollars, when known. */
  spentToday?: number;
}

export interface ConnectionsInfo {
  agents: AgentConnection[];
  /** The agent that runs prompts by default. */
  defaultAgent?: string;
  /** The daily cost cap per agent, in dollars. */
  costCaps: Record<string, number>;
  /** inspa as an MCP server: running, or not known yet (the engine gap on #314). */
  mcp: "running" | "stopped" | "unknown";
  /** From inspa/extensions/: critics, checks, house rules. */
  extensions: Array<{ name: string; kind: string }>;
}

/** Share › Snapshot link (FR-17, `GET /api/share/snapshot`), in the editor's words. */
export interface ShareSupport {
  /** A snapshot can be published here (or will work once Pages is turned on). */
  snapshot: boolean;
  /** Why not, as a plain sentence to show, when `snapshot` is false. Live and Private links still work. */
  reason?: string;
  /** The one-time notice ("Pages sites are public by URL") was accepted for this project. Remembered by the host. */
  noticeAccepted: boolean;
  /** The notice to ask once per project. */
  notice: string;
}

/** One screen of a snapshot: its name, route (root-absolute), state query and size. */
export interface SnapshotFrame {
  name: string;
  route: string;
  search?: string;
  width?: number;
  height?: number;
}

export interface SnapshotRequest {
  title: string;
  frames: SnapshotFrame[];
  /** The designer accepted the public notice just now. */
  acceptNotice?: boolean;
}

/** A published snapshot's link (null until Pages is on, with `note` saying what's left), or why it didn't publish. */
export type SnapshotResult =
  | { ok: true; url: string | null; note?: string }
  | { ok: false; message: string; needsNotice?: boolean; notice?: string };

export interface SettingsPatch {
  costCap?: { agent: string; dollars: number };
  defaultAgent?: string;
}

interface EditorContextValue {
  session: SessionStore;
  doc: DocStore;
  view: ViewStore;
  commands: EditorCommands;
}

export const EditorContext = createContext<EditorContextValue | null>(null);

function useEditorContext(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("@inspa/editor: no <Editor> above this component");
  return ctx;
}

/** A slice of the session mirror. */
export function useSession<U>(selector: (s: SessionState) => U): U {
  return useStore(useEditorContext().session, selector);
}

/** A slice of the canvas document. */
export function useDoc<U>(selector: (s: DocState) => U): U {
  return useStore(useEditorContext().doc, selector);
}

/** A slice of the view state. */
export function useView<U>(selector: (s: ViewState) => U): U {
  return useStore(useEditorContext().view, selector);
}

/** The session store itself, to read it from handlers without subscribing. */
export function useSessionApi(): SessionStore {
  return useEditorContext().session;
}

/** The view store itself, to set it from handlers without subscribing. */
export function useViewApi(): ViewStore {
  return useEditorContext().view;
}

export function useCommands(): EditorCommands {
  return useEditorContext().commands;
}

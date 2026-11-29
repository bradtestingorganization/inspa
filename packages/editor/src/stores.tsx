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
  reviewLink?: () => void;
  sessionRules?: () => void;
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

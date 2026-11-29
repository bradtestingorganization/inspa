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
  /** The people island: Share. */
  share?: () => void;
  /** The people island: Hand off. */
  handOff?: () => void;
  /** The empty canvas (SH-6): Add a preview URL, Start a draft, Point at a route. */
  addPreviewUrl?: () => void;
  startDraft?: () => void;
  pointAtRoute?: () => void;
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

/** The view store itself, to set it from handlers without subscribing. */
export function useViewApi(): ViewStore {
  return useEditorContext().view;
}

export function useCommands(): EditorCommands {
  return useEditorContext().commands;
}

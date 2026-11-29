/**
 * The new editor's shell (master doc › E00 Editor overhaul): the canvas is the whole window, and the chrome floats
 * over it as islands that each appear only when they have a job. So far (#312, parts 1 and 2): the infinite canvas
 * with its free frames and flow arrows (no screen groups), the zoom island, and the two top islands, the project
 * island and the people island, with History and the main menu hung off the first. The Screens panel, the inspector,
 * the command bar and sheets are the next slices.
 *
 * The editor holds no project state. It reads the session and doc stores (mirrors the host feeds) and its own
 * view store, and asks the host for every change through `commands`. Styles: the inspa tokens, the kit's islands
 * (@inspa/kit/islands.css) and its controls, then this package's own layout (editor.css).
 */
import { useMemo, useState } from "react";
import "@inspa/kit/tokens.css";
import "@inspa/kit/islands.css";
import "./editor.css";
import { Canvas } from "./Canvas.js";
import { createDocStore, type DocStore } from "./doc.js";
import { PeopleIsland, ProjectIsland } from "./islands.js";
import { Popovers } from "./popovers.js";
import type { SessionStore } from "./session.js";
import type { SnapshotSource } from "./snapshots.js";
import { EditorContext, type EditorCommands } from "./stores.js";
import { createViewStore, type ViewStore } from "./view.js";

export interface EditorProps {
  /** The session mirror the host feeds. */
  session: SessionStore;
  /** The canvas document the host feeds (frames and flow arrows); by default an empty one. */
  doc?: DocStore;
  /** The view store; by default a new one per mount (tests pass their own). */
  view?: ViewStore;
  commands?: EditorCommands;
  /** Where the frames' snapshot tiles come from (SH-3); by default none, so frames out of the live budget are blocks. */
  snapshots?: SnapshotSource;
}

const NO_COMMANDS: EditorCommands = {};

export function Editor({ session, doc: docProp, view: viewProp, commands = NO_COMMANDS, snapshots }: EditorProps) {
  const [ownView] = useState(() => viewProp ?? createViewStore());
  const [ownDoc] = useState(() => docProp ?? createDocStore());
  const view = viewProp ?? ownView;
  const doc = docProp ?? ownDoc;
  const value = useMemo(() => ({ session, doc, view, commands }), [session, doc, view, commands]);
  return (
    <EditorContext.Provider value={value}>
      <div className="ed" data-testid="editor" data-editor="2">
        {/* The canvas, edge to edge under the islands: free frames joined by flow arrows. */}
        <Canvas snapshots={snapshots} />
        <ProjectIsland />
        <PeopleIsland />
        <Popovers />
      </div>
    </EditorContext.Provider>
  );
}

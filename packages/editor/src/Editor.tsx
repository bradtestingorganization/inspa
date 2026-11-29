/**
 * The new editor's shell (master doc › E00 Editor overhaul): the canvas is the whole window, and the chrome floats
 * over it as islands that each appear only when they have a job. This first slice of #312 is the canvas and the two
 * top islands, the project island and the people island, with History and the main menu hung off the first. The
 * Screens panel, the inspector, the command bar, frames and sheets are the next slices.
 *
 * The editor holds no project state. It reads the session store (a mirror of the daemon, fed by the host) and its own
 * view store, and asks the host for every change through `commands`. Styles: the inspa tokens, the kit's islands
 * (@inspa/kit/islands.css) and its controls, then this package's own layout (editor.css).
 */
import { useMemo, useState } from "react";
import "@inspa/kit/tokens.css";
import "@inspa/kit/islands.css";
import "./editor.css";
import { PeopleIsland, ProjectIsland } from "./islands.js";
import { Popovers } from "./popovers.js";
import type { SessionStore } from "./session.js";
import { EditorContext, type EditorCommands } from "./stores.js";
import { createViewStore, type ViewStore } from "./view.js";

export interface EditorProps {
  /** The session mirror the host feeds. */
  session: SessionStore;
  /** The view store; by default a new one per mount (tests pass their own). */
  view?: ViewStore;
  commands?: EditorCommands;
}

const NO_COMMANDS: EditorCommands = {};

export function Editor({ session, view: viewProp, commands = NO_COMMANDS }: EditorProps) {
  const [ownView] = useState(() => viewProp ?? createViewStore());
  const view = viewProp ?? ownView;
  const value = useMemo(() => ({ session, view, commands }), [session, view, commands]);
  return (
    <EditorContext.Provider value={value}>
      <div className="ed" data-testid="editor" data-editor="2">
        {/* The canvas, edge to edge under the islands. Frames on it are the next slice (#312). */}
        <div className="ed-canvas" role="region" aria-label="Canvas" data-testid="editor-canvas" />
        <ProjectIsland />
        <PeopleIsland />
        <Popovers />
      </div>
    </EditorContext.Provider>
  );
}

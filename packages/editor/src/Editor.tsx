/**
 * The new editor's shell (master doc › E01 Editor, E07 Islands): the canvas is the whole window, and the chrome floats
 * over it as islands. Slice 1 of #312 is the canvas, the camera, the navigator and the two top islands: the project
 * island and the people island (SH-7 to SH-17), with their popovers. The rail, the inspector, the composer, frames and
 * sheets are the next slices.
 *
 * The editor holds no project state. It reads the session store (a mirror of the daemon, fed by the host) and its own
 * view store, and asks the host for every change through `commands`. Styles: the inspa tokens, the kit's islands
 * (@inspa/kit/islands.css) and its controls, then this package's own layout (editor.css).
 */
import { useEffect, useMemo, useState } from "react";
import "@inspa/kit/tokens.css";
import "@inspa/kit/islands.css";
import "./editor.css";
import { readDepth } from "./depth.js";
import { useEditorKeys } from "./keys.js";
import { PeopleIsland } from "./PeopleIsland.js";
import { Popovers } from "./popovers.js";
import { ProjectIsland } from "./ProjectIsland.js";
import type { Depth, SessionStore } from "./session.js";
import { EditorContext, type EditorCommands } from "./stores.js";
import { createViewStore, type ViewStore } from "./view.js";

export interface EditorProps {
  /** The session mirror the host feeds. */
  session: SessionStore;
  /** The view store; by default a new one per mount (tests pass their own). */
  view?: ViewStore;
  commands?: EditorCommands;
  /** The depth for a project with none remembered (SY-3: Simple for HTML/CSS and new projects, Pro for repos). */
  depth?: Depth;
}

const NO_COMMANDS: EditorCommands = {};

export function Editor({ session, view: viewProp, commands = NO_COMMANDS, depth = "pro" }: EditorProps) {
  const [ownView] = useState(() => viewProp ?? createViewStore({ depth }));
  const view = viewProp ?? ownView;
  const value = useMemo(() => ({ session, view, commands }), [session, view, commands]);
  useEditorKeys(view, session, commands);
  useDepthMemory(session, view, depth);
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

/** SH-15: the depth remembered for this project, once the host says which project it is. */
function useDepthMemory(session: SessionStore, view: ViewStore, fallback: Depth) {
  useEffect(() => {
    let project = session.getState().project;
    const apply = () => view.getState().setDepth(readDepth(project) ?? fallback);
    if (project) apply();
    return session.subscribe((s) => {
      if (s.project === project) return;
      project = s.project;
      apply();
    });
  }, [session, view, fallback]);
}

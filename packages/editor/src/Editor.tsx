/**
 * The new editor's shell (master doc › E00 Editor overhaul, E07 Islands): the canvas is the whole window, and the
 * chrome floats over it as islands that each appear only when they have a job. So far (#312, parts 1 and 2, and
 * #404): the infinite canvas with its free frames and flow arrows (no screen groups), the zoom island, and the two top
 * islands to E07 (SH-7 to SH-17), the project island and the people island, with their popovers (main menu, project,
 * app status, session, History, Share), the depth (Simple or Pro) and ⌘\ to hide the chrome. The Screens panel, the
 * inspector, the command bar and sheets are the next slices.
 *
 * The editor holds no project state. It reads the session and doc stores (mirrors the host feeds) and its own
 * view store, and asks the host for every change through `commands`. Styles: the inspa tokens, the kit's islands
 * (@inspa/kit/islands.css) and its controls, then this package's own layout (editor.css).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import "@inspa/kit/tokens.css";
import "@inspa/kit/islands.css";
import "@inspa/kit/surfaces.css";
import "./editor.css";
import { Canvas } from "./Canvas.js";
import { createDocStore, type DocStore } from "./doc.js";
import { Inspector } from "./inspector/Inspector.js";
import { InspectorProvider } from "./inspector/InspectorProvider.js";
import { type OverlayCommands, OverlayCommandsContext } from "./overlay/commands.js";
import { useEditorKeys } from "./keys.js";
import { useFirstRun, useShellCommands } from "./shellCommands.js";
import { useWindowSize } from "./windowSize.js";
import { LibraryStage } from "./system/LibraryStage.js";
import { Rail } from "./panels/Rail.js";
import { OpenPageBar } from "./frames/OpenPage.js";
import { SampleBar } from "./frames/SampleChip.js";
import { ToolBar } from "./ToolBar.js";
import { Regions } from "./regions.js";
import { PeopleIsland } from "./PeopleIsland.js";
import { Popovers } from "./popovers.js";
import { ChromeHint, ProjectIsland } from "./ProjectIsland.js";
import { PeopleLayer } from "./people/PeopleLayer.js";
import { restrictCommands, restrictOverlay } from "./people/enforce.js";
import { roleOf } from "./people/roles.js";
import { useStore } from "zustand";
import type { RunsHost } from "./runs/cards.js";
import { RunsCanvas } from "./runs/RunsCanvas.js";
import { FrameDeleteKey } from "./frames/FrameDeleteKey.js";
import { EDITOR_WRITES, OVERLAY_WRITES, readOnlyWhile } from "./history/readOnly.js";
import { OutsideQuestionsFeed } from "./panels/OutsideQuestions.js";
import { RunNotifications } from "./surfaces/Overlays.js";
import { Surfaces } from "./surfaces/Surfaces.js";
import type { Depth, SessionStore } from "./session.js";
import { readShipCode } from "./settings/shipCode.js";
import { watchOsThemeCrossfade } from "./settings/theme.js";
import { useOpenAt, type OpenAt } from "./home/openAt.js";
import { Sheets } from "./sheets/Sheets.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "./snapshots.js";
import { ThumbsContext } from "./inspector/thumbs.js";
import { PrototypeSurfaces } from "./drafts/PrototypeSurfaces.js";
import { EditorContext, type EditorCommands } from "./stores.js";
import { undoableFrames, undoableNotes } from "./undo/undoable.js";
import { undoRouter } from "./undo/undoRouter.js";
import { FramesProvider, type FramesProp } from "./frames/facts.js";
import { exposeCameraTrace } from "./cameraRequest.js";
import { createViewStore, type ViewStore } from "./view.js";

export interface EditorProps {
  /** The session mirror the host feeds. */
  session: SessionStore;
  /** The canvas document the host feeds (frames and flow arrows); by default an empty one. */
  doc?: DocStore;
  /** The view store; by default a new one per mount (tests pass their own). */
  view?: ViewStore;
  commands?: EditorCommands;
  /** The depth, which follows the file (SY-3): Simple for a draft (HTML/CSS, new), Pro for a repo. The host says which. */
  depth?: Depth;
  /** The project's library is open, not a design. */
  library?: boolean;
  /** The frame facts the host feeds and the frame commands it offers (#486); by default none. */
  frames?: FramesProp;
  /** Where the frames' snapshot tiles come from (SH-3); by default none, so frames out of the live budget are blocks. */
  snapshots?: SnapshotSource;
  /** The page to show first (Home › Open a page). */
  openAt?: OpenAt;
  /** The widths the project's CSS declares (`/api/breakpoints`), for the inspector's scope chip (IN-3). */
  breakpoints?: readonly number[];
  /** The runs the host feeds and the commands on them (E11 RN-1 to RN-3, #610); with its saved chats; without it Chat only says what a message will change. */
  runs?: RunsHost;
  /** The overlay's direct-edit commands and the host's locks (E06 OV-6 to OV-11); without it those edits are off. */
  overlay?: OverlayCommands;
}

const NO_COMMANDS: EditorCommands = {};
const NO_OVERLAY: OverlayCommands = {};

export function Editor({
  session,
  doc: docProp,
  view: viewProp,
  commands: hostCommands = NO_COMMANDS,
  depth = "repo",
  library = false,
  frames,
  snapshots,
  openAt,
  breakpoints,
  runs,
  overlay: hostOverlay,
}: EditorProps) {
  // PP-10: what your role can do. Cloud feeds it (`you.role`); a local session is the host's. A command a role can't use is left out.
  const role = useStore(session, (s) => roleOf(s.you?.role));
  const allowed = useMemo(() => restrictCommands(role, hostCommands), [role, hostCommands]);
  const overlay = useMemo(() => restrictOverlay(role, hostOverlay), [role, hostOverlay]);
  const [ownView] = useState(() => viewProp ?? createViewStore({ depth, library, shipCode: readShipCode() }));
  const [ownDoc] = useState(() => docProp ?? createDocStore());
  const view = viewProp ?? ownView;
  const doc = docProp ?? ownDoc;
  // One Undo for the code and the canvas: the host's Undo and Redo of the steps are asked for by it.
  const steps = useRef(allowed);
  steps.current = allowed;
  useEffect(() => undoRouter.attach(session, () => steps.current), [session]);
  const commands = useMemo<EditorCommands>(
    () => ({
      ...undoableNotes(allowed, doc),
      ...(allowed.undo ? { undo: undoRouter.undo } : {}),
      ...(allowed.redo ? { redo: undoRouter.redo } : {}),
    }),
    [allowed, doc],
  );
  const framesNow = useMemo(() => frames && { ...frames, ...(frames.commands ? { commands: undoableFrames(frames.commands, doc) } : {}) }, [frames, doc]);
  // CS-1 test hook: the camera trace (every move with its request kind), for automated browsers only.
  useEffect(() => exposeCameraTrace(view), [view]);
  // The empty canvas's "Point at a route" and "Add a preview URL" open their own small sheets unless the host brings its own.
  // SF-10: viewing a History step is read-only; the inspector's and the canvas's writes are left out until Back to now.
  const viewing = useStore(view, (s) => s.historyViewing !== null);
  // ⌘\ (V3-04 MO-FO-5/6): the default chrome is hidden; each island runs its own exit, the wrapper only says so.
  const chromeHidden = useStore(view, (s) => s.chromeHidden);
  const withStarts = useMemo<EditorCommands>(
    () =>
      readOnlyWhile(
        viewing,
        { pointAtRoute: () => view.getState().openSheet("route"), addPreviewUrl: () => view.getState().openSheet("preview"), ...commands },
        EDITOR_WRITES,
      ),
    [view, commands, viewing],
  );
  const overlayNow = useMemo(() => readOnlyWhile(viewing, overlay ?? NO_OVERLAY, OVERLAY_WRITES), [viewing, overlay]);
  const value = useMemo(() => ({ session, doc, view, commands: withStarts }), [session, doc, view, withStarts]);
  useEditorKeys(view, session, commands);
  useShellCommands(view, session, commands);
  useWindowSize(view);
  useFirstRun();
  useFileDepth(session, view, depth);
  useOpenAt(doc, view, openAt, commands.addPages);
  useEffect(() => watchOsThemeCrossfade(), []);
  return (
    <EditorContext.Provider value={value}>
      <FramesProvider value={framesNow}>
        <OverlayCommandsContext.Provider value={overlayNow}>
          <InspectorProvider>
            <div className="ed" data-testid="editor" data-editor="2">
              {/* The canvas, edge to edge under the islands: free frames joined by flow arrows. */}
              <Canvas snapshots={snapshots} {...(runs ? { runs: runs.store } : {})} />
              {runs && <RunsCanvas host={runs} />}
              {runs && <RunNotifications store={runs.store} />}
              <OutsideQuestionsFeed />
              <PeopleLayer />
              {/* V3-04 › DOM contract: the default chrome (the islands ⌘\ hides), one element that gains data-hidden. It
                    lays nothing out (display: contents), so each island keeps its own place and motion. */}
              <div className="ed-chrome" data-testid="editor-chrome-default" data-hidden={chromeHidden ? "" : undefined} style={{ display: "contents" }}>
                <ProjectIsland {...(runs ? { runs: runs.store } : {})} />
                <PeopleIsland />
                <Rail {...(runs ? { runs } : {})} {...(snapshots ? { snapshots } : {})} />
                <OpenPageBar />
                <SampleBar />
                <ToolBar {...(snapshots ? { snapshots } : {})} />
                <FrameDeleteKey />
                <Inspector breakpoints={breakpoints} {...(snapshots ? { snapshots } : {})} />
              </div>
              <ThumbsContext.Provider value={snapshots ?? NO_SNAPSHOTS}>
                <LibraryStage />
                <Popovers />
                <Sheets />
              </ThumbsContext.Provider>
              <PrototypeSurfaces />
              <Surfaces />
              <ChromeHint />
              {/* V3-04: F6's region walk and glow, and the editor's live regions. */}
              <Regions />
            </div>
          </InspectorProvider>
        </OverlayCommandsContext.Provider>
      </FramesProvider>
    </EditorContext.Provider>
  );
}

/**
 * SY-3: the view takes the depth the host says the open file has, once the host says which project it is, and again
 * whenever the project changes. Nothing is remembered: there is no Simple/Pro switch (Decisions › "Files, not modes",
 * 29 Nov: SH-15 goes).
 */
function useFileDepth(session: SessionStore, view: ViewStore, depth: Depth) {
  useEffect(() => {
    let project = session.getState().project;
    const apply = () => view.getState().setDepth(depth);
    if (project) apply();
    return session.subscribe((s) => {
      if (s.project === project) return;
      project = s.project;
      apply();
    });
  }, [session, view, depth]);
}

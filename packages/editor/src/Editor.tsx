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
import { FlowPlay } from "./flow/FlowPlay.js";
import { useEffect, useMemo, useState } from "react";
import "@inspa/kit/tokens.css";
import "@inspa/kit/islands.css";
import "@inspa/kit/surfaces.css";
import "./editor.css";
import { Canvas } from "./Canvas.js";
import { Composer } from "./composer/Composer.js";
import { createDocStore, type DocStore } from "./doc.js";
import { Inspector } from "./inspector/Inspector.js";
import { InspectorProvider } from "./inspector/InspectorProvider.js";
import { type OverlayCommands, OverlayCommandsContext } from "./overlay/commands.js";
import { useEditorKeys } from "./keys.js";
import { useFirstRun, useShellCommands } from "./shellCommands.js";
import { useWindowSize } from "./windowSize.js";
import { Rail } from "./panels/Rail.js";
import { Regions } from "./regions.js";
import { PeopleIsland } from "./PeopleIsland.js";
import { Popovers } from "./popovers.js";
import { ChromeHint, ProjectIsland } from "./ProjectIsland.js";
import { Runs, type RunsHost } from "./runs/Runs.js";
import { PeopleLayer } from "./people/PeopleLayer.js";
import { restrictCommands, restrictOverlay } from "./people/enforce.js";
import { can, roleOf } from "./people/roles.js";
import { useStore } from "zustand";
import { RunsCanvas } from "./runs/RunsCanvas.js";
import { FrameDeleteKey } from "./frames/FrameDeleteKey.js";
import { EDITOR_WRITES, OVERLAY_WRITES, readOnlyWhile } from "./history/readOnly.js";
import { RunNotifications } from "./surfaces/Overlays.js";
import { RunsDecideBridge } from "./runs/DecideBridge.js";
import { Surfaces } from "./surfaces/Surfaces.js";
import type { Depth, SessionStore } from "./session.js";
import { readShipCode } from "./settings/shipCode.js";
import { watchOsThemeCrossfade } from "./settings/theme.js";
import type { ExtraSettingsSection } from "./settings/SettingsSheet.js";
import { Sheets } from "./sheets/Sheets.js";
import { Tools } from "./present/Tools.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "./snapshots.js";
import { ThumbsContext } from "./inspector/thumbs.js";
import { EditorContext, type EditorCommands } from "./stores.js";
import { FramesProvider, type FramesProp } from "./frames/facts.js";
import { exposeCameraTrace } from "./cameraRequest.js";
import { createViewStore, type ViewStore } from "./view.js";
import { CrashOffer } from "./feedback/FeedbackSheet.js";
import { CloudSlotsContext, CloudUpdateNotice } from "./cloud/SlotHosts.js";
import { useCloud, type CloudHost } from "./cloud/useCloud.js";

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
  /** The frame facts the host feeds and the frame commands it offers (#486); by default none. */
  frames?: FramesProp;
  /** Where the frames' snapshot tiles come from (SH-3); by default none, so frames out of the live budget are blocks. */
  snapshots?: SnapshotSource;
  /** Sections the host adds to Settings after the editor's own (#278's Client). */
  settingsSections?: ExtraSettingsSection[];
  /** The widths the project's CSS declares (`/api/breakpoints`), for the inspector's scope chip (IN-3). */
  breakpoints?: readonly number[];
  /** The runs the host feeds and the commands on them (E11 RN-1 to RN-3, #610); without it no pill or tray. */
  runs?: RunsHost;
  /** The overlay's direct-edit commands and the host's locks (E06 OV-6 to OV-11); without it those edits are off. */
  overlay?: OverlayCommands;
  /** Cloud's signed UI bundle (E15 SY-8, #953): the key, the fetcher, the cache and the account; without it the slots stay empty. */
  cloud?: CloudHost;
}

const NO_COMMANDS: EditorCommands = {};
const NO_OVERLAY: OverlayCommands = {};

export function Editor({
  session,
  doc: docProp,
  view: viewProp,
  commands: hostCommands = NO_COMMANDS,
  depth = "repo",
  frames,
  snapshots,
  settingsSections,
  breakpoints,
  runs,
  overlay: hostOverlay,
  cloud,
}: EditorProps) {
  const { slots: cloudSlotStore, status: cloudStatus, enabled: cloudEnabled } = useCloud(cloud);
  const cloudSlots = useMemo(() => ({ slots: cloudSlotStore, status: cloudStatus, enabled: cloudEnabled }), [cloudSlotStore, cloudStatus, cloudEnabled]);
  // PP-10: what your role can do. Cloud feeds it (`you.role`); a local session is the host's. A command a role can't use is left out.
  const role = useStore(session, (s) => roleOf(s.you?.role));
  const commands = useMemo(() => restrictCommands(role, hostCommands), [role, hostCommands]);
  const overlay = useMemo(() => restrictOverlay(role, hostOverlay), [role, hostOverlay]);
  const [ownView] = useState(() => viewProp ?? createViewStore({ depth, shipCode: readShipCode() }));
  const [ownDoc] = useState(() => docProp ?? createDocStore());
  const view = viewProp ?? ownView;
  const doc = docProp ?? ownDoc;
  // CS-1 test hook: the camera trace (every move with its request kind), for automated browsers only.
  useEffect(() => exposeCameraTrace(view), [view]);
  // The empty canvas's "Point at a route" and "Add a preview URL" open their own small sheets unless the host brings its own.
  // SF-10: viewing a History step is read-only; the inspector's and the canvas's writes are left out until Back to now.
  const viewing = useStore(view, (s) => s.historyViewing !== null);
  // Home is its own top level: while it shows, the project's chrome (composer, tools, panels, history) is hidden, not unloaded.
  const home = useStore(view, (s) => s.sheet === "home");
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
  useEffect(() => watchOsThemeCrossfade(), []);
  return (
    <EditorContext.Provider value={value}>
      <CloudSlotsContext.Provider value={cloudSlots}>
        <FramesProvider value={frames}>
          <OverlayCommandsContext.Provider value={overlayNow}>
            <InspectorProvider>
              <div className="ed" data-testid="editor" data-editor="2" data-home={home ? "" : undefined}>
                {/* The canvas, edge to edge under the islands: free frames joined by flow arrows. */}
                <Canvas snapshots={snapshots} />
                {runs && <RunsCanvas host={runs} />}
                {runs && <RunsDecideBridge host={runs} />}
                {runs && <RunNotifications store={runs.store} />}
                <PeopleLayer />
                {/* V3-04 › DOM contract: the default chrome (the islands ⌘\ hides), one element that gains data-hidden. It
                    lays nothing out (display: contents), so each island keeps its own place and motion. */}
                <div className="ed-chrome" data-testid="editor-chrome-default" data-hidden={chromeHidden ? "" : undefined} style={{ display: "contents" }}>
                  <ProjectIsland {...(runs ? { runs: runs.store } : {})} />
                  <PeopleIsland />
                  <Rail />
                  <FrameDeleteKey />
                  <Inspector breakpoints={breakpoints} {...(snapshots ? { snapshots } : {})} {...(runs ? { runs } : {})} />
                  {(can(role, "prompt") || can(role, "comment")) && <Composer {...(snapshots ? { snapshots } : {})} />}
                </div>
                <Popovers />
                <Sheets settingsSections={settingsSections} />
                <CrashOffer />
                <Surfaces />
                <ChromeHint />
                <Tools />
                <FlowPlay />
                {runs && (
                  <ThumbsContext.Provider value={snapshots ?? NO_SNAPSHOTS}>
                    <Runs host={runs} />
                  </ThumbsContext.Provider>
                )}
                <CloudUpdateNotice />
                {/* V3-04: F6's region walk and glow, and the editor's live regions. */}
                <Regions />
              </div>
            </InspectorProvider>
          </OverlayCommandsContext.Provider>
        </FramesProvider>
      </CloudSlotsContext.Provider>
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

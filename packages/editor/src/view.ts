/**
 * The view store (docs/architecture.md, "The editor's three stores"): what this window shows, local and never
 * synced, holding nothing about the project: which island popover is open, the camera, the selected frame, whether
 * the chrome is hidden (⌘\) and the file's depth fact (a draft or a repo file). Panels and hover join it with the slices that need them
 * (#312). The camera changes on every wheel event, so nothing in React reads it whole: the canvas writes it to the DOM
 * from a subscription (docs/polish.md, "camera ... write transforms outside React"), and the zoom readout reads it
 * rounded.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCameraTrace, traceNow, type CameraMove, type CameraRequest } from "./cameraRequest.js";
import type { Camera } from "./doc.js";
import { endGesture, enterDraw, leaveDraw, toggleLock } from "./scene/mode.js";
import type { Depth } from "./session.js";

/** A popover hung off an island (master doc › E07 Islands; V3-05: project/zoom; V3-12: more ⋯). One at a time. */
export type Popover = "menu" | "project-menu" | "project" | "status" | "session" | "share" | "export" | "zoom" | "more";

/** A sheet (master doc › E12 SF-1): one at a time, over the canvas. */
export type SheetId = "shortcuts" | "settings" | "home" | "handoff" | "system" | "sessions" | "import" | "route" | "preview" | "history" | "feedback";

/** The Settings sheet's sections (C10); a host adds its own by id (EditorProps.settingsSections). */
const CONNECTORS_KEY = "inspa:show-connectors";
function readConnectors(): boolean {
  try {
    return globalThis.localStorage?.getItem(CONNECTORS_KEY) === "1";
  } catch {
    return false;
  }
}
function writeConnectors(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(CONNECTORS_KEY, on ? "1" : "0");
  } catch {
    /* private mode: it just isn't kept */
  }
}

const COMMENTS_KEY = "inspa:show-comments";
/** Comments are shown unless the person turned them off (C); kept across reloads. */
function readComments(): boolean {
  try {
    return globalThis.localStorage?.getItem(COMMENTS_KEY) !== "0";
  } catch {
    return true;
  }
}
function writeComments(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(COMMENTS_KEY, on ? "1" : "0");
  } catch {
    /* private mode: it just isn't kept */
  }
}

/** What a new comment is about: a live element (`src` + `nth`), a frame (`frame:<id>`) or a drawn layer (`layer:<id>`). */
export interface CommentTarget {
  src: string;
  nth?: number;
  name: string;
  isComponent?: boolean;
  frameId?: string;
}

/** The draw tools (E16). There is no Move tool: select mode picks, drags and deletes the layers. */
export type DrawTool = "frame" | "note" | "rect" | "ellipse" | "line" | "arrow" | "pencil" | "text";

/** A drawn layer as the composer and the prompt see it. */
export interface DrawnRef {
  id: string;
  name: string;
  kind: string;
  box: { x: number; y: number; w: number; h: number };
  text?: string;
}

export type SettingsSection = "general" | "appearance" | "agents" | "connections" | "shortcuts" | (string & {});

/**
 * A tool sheet over the canvas (E12 SF-1): the Crit deck (P1-6) of these frames, Export as PNG of these frames (or the
 * selected elements), or a flow's report (E05). One at a time; `Tools` (present/Tools.tsx) draws it.
 */
export type ToolRequest =
  | { kind: "crit"; ids: readonly string[]; title?: string }
  | { kind: "export"; ids: readonly string[] }
  | { kind: "report"; flow: string };

export interface ViewData {
  popover: Popover | null;
  /** The open sheet, or null. Opening one closes any popover. */
  sheet: SheetId | null;
  /** The section the Settings sheet shows. */
  settingsSection: SettingsSection;
  /** A row Settings focuses when it opens ("signin": Agents › Sign in, from the composer's Sign in to Claude, ON-4), or null. */
  settingsFocus: string | null;
  /** "I ship code" (Terms): git words show only when it is on. Per person, remembered (shipCode.ts). */
  shipCode: boolean;
  /** The canvas camera. */
  camera: Camera;
  /** True once the camera was set by a person or by fitting the frames: the canvas fits itself only before that. */
  placed: boolean;
  /**
   * Every selected frame (a marquee selects several, SH-1), in canvas order; `selected` is the first of them, the one
   * F flies to. Empty when nothing is selected.
   */
  selection: readonly string[];
  /** The selected frame's id, or null. */
  selected: string | null;
  /** The focused frame (E04 FR-1; double-click): the others dim. Only ever a selected frame; it follows a single click to another frame. */
  focusedFrame: string | null;
  /** `prefers-reduced-motion`, read once when the editor opens (docs/polish.md). */
  reducedMotion: boolean;
  /** The minimap above the navigator (SH-5): M or the map button opens it, and it stays open until closed. */
  minimap: boolean;
  /** ⌘\ hid all chrome (master doc › E14 System, SY-1): the islands, the navigator and the minimap read it. */
  chromeHidden: boolean;
  /** The open file's depth (SY-3): "draft" or "repo", a fact of the file (`fileDepth` adds "I ship code"). The host sets it; nobody switches it. */
  depth: Depth;
  /** ⇧C (E05, SY-1): the connector and flow arrows are drawn on the canvas. Off by default; kept across reloads. */
  allConnectors: boolean;
  /** The frame under the pointer (E05): its connectors are at full strength, like the selected frame's. */
  hoveredFrame: string | null;
  /** A frame being dragged, where it is now (canvas px): connectors re-route live before the move is saved. */
  dragging: { id: string; x: number; y: number } | null;
  /** The selected connector (E05 › Select): drawn blue, with its popover. Selecting one clears the frame selection. */
  selectedConnector: string | null;
  /** Connectors hidden from the canvas (E05 › Delete: a code link can only be hidden); the canvas menu brings them back. */
  hiddenConnectors: readonly string[];
  /** The picked flow (E05 FR-14): other frames dim to 30%, its steps get ink numbers, the Screens list narrows to it. */
  flow: string | null;
  /** A flow being played full-window (FR-14 › Play): which flow and the step on screen. */
  playing: { flow: string; at: number } | null;
  /** The open tool sheet (crit deck, export, flow report), or null. */
  tool: ToolRequest | null;
  /** History and changes (C11): the step whose entry it opens on, or null for the latest. */
  historyAt: number | null;
  /** When History was last seen (ms): a step made after it puts the blue dot on the History button (SH-12). */
  historySeenAt: number;
  /** The frames the History entry under the pointer changed (C11): outlined on the canvas while it is hovered. */
  historyHover: readonly string[];
  /** The History step being viewed (V3-10 / SF-10): its step number, time ("13:30"), turns ago count, and touched frame ids. */
  historyViewing: { n: number; at: string; turnsAgo?: number; frames?: readonly string[]; restorable?: boolean } | null;
  /**
   * The Viewing banner's Restore to here (V3-10 Anatomy › Viewing banner): the viewed step that History should restore
   * to, or null. History owns the restore (its plan, the toast with Undo restore), so the banner only asks.
   */
  historyRestoreAsk: number | null;
}

export interface ViewState extends ViewData {
  /** Opens `p` (closing any other), or closes everything with null. */
  open: (p: Popover | null) => void;
  /** Opens `p`, or closes it when it is the one open. */
  toggle: (p: Popover) => void;
  /**
   * Moves the camera (and marks it placed). Every move says who asked for it (CS-1): the one way to write the camera,
   * so a move nobody requested cannot be written silently. A move that changes nothing is not a move and is not traced.
   */
  setCamera: (c: Camera, kind: CameraRequest) => void;
  /** The camera's recent moves with their request kinds, oldest first (the test hooks read it). */
  cameraTrace: () => readonly CameraMove[];
  /** Selects these frames (a marquee), or nothing with an empty list. */
  selectMany: (ids: readonly string[]) => void;
  /** Selects a frame, or nothing with null. */
  select: (id: string | null) => void;
  /** The image notes selected on the canvas (an image dropped on empty canvas): Delete removes them, with an Undo. */
  selectedNotes: readonly string[];
  /** Selects image notes; `keepFrames` leaves the frame selection as it is (the marquee adds both). */
  setSelectedNotes: (ids: readonly string[], keepFrames?: boolean) => void;
  /** C: comment pins and threads are drawn on the canvas. A plain visibility toggle; on by default, kept across reloads. */
  showComments: boolean;
  toggleComments: () => void;
  setShowComments: (on: boolean) => void;
  /** The object a new comment is being written on (the inline box), or null. Opening one turns the comments on. */
  commentTarget: CommentTarget | null;
  openComment: (t: CommentTarget | null) => void;
  /** Draw mode (E16 "Draw anywhere"): the tool in hand, or null when the canvas is in select mode. */
  draw: DrawTool | null;
  /** The tool stays after a gesture (Pencil, or any tool locked with a double-click, ⇧ or Q). */
  drawLocked: boolean;
  /** One gesture made its layer: a one-shot tool goes back to select (`keep`: ⇧ held, the tool stays). */
  endGesture: (keep?: boolean) => void;
  /** Leave draw mode (V, Esc, the strip's Draw key). */
  leaveDraw: () => void;
  /** Q: lock the tool in hand, or let the lock go. */
  toggleDrawLock: () => void;
  setDraw: (tool: DrawTool | null, locked?: boolean) => void;
  /** The drawn layers selected (E16): they ride to the composer as chips, like a selected element. */
  drawSelection: readonly DrawnRef[];
  setDrawSelection: (refs: readonly DrawnRef[]) => void;
  /** Frames and drawn layers picked together (a marquee, the Layers panel): one set, the other kinds let go. */
  pickMany: (frames: readonly string[], layers: readonly DrawnRef[]) => void;
  /** Focuses a frame (selecting it), or clears the focus with null and keeps the selection (Esc). */
  focusFrame: (id: string | null) => void;
  /** Opens or closes the minimap. */
  toggleMinimap: () => void;
  /** ⌘\: hides all chrome, or brings it back. Hiding closes any open popover. */
  toggleChrome: () => void;
  setDepth: (d: Depth) => void;
  /** Opens a sheet (on a section, for Settings, with a row to focus), closing any popover; null closes it. */
  openSheet: (id: SheetId | null, section?: SettingsSection, focus?: string) => void;
  /** Settings took its focus row: forget it, so the next opening focuses as usual. */
  clearSettingsFocus: () => void;
  setSettingsSection: (s: SettingsSection) => void;
  setShipCode: (on: boolean) => void;
  /** ⇧C: shows the connector and flow arrows, or hides them. */
  toggleConnectors: () => void;
  setHoveredFrame: (id: string | null) => void;
  /** Outlines these frames for the hovered History entry, or none with an empty list. */
  setHistoryHover: (ids: readonly string[]) => void;
  setDragging: (d: { id: string; x: number; y: number } | null) => void;
  selectConnector: (id: string | null) => void;
  /** Hides a connector (and clears its selection). */
  hideConnector: (id: string) => void;
  /** Brings every hidden connector back. */
  showHiddenConnectors: () => void;
  /** Picks a flow, or none. Picking the picked one again puts it down. */
  pickFlow: (id: string | null) => void;
  /** Plays a flow from step `at`, moves to another step, or (null) stops playing. */
  play: (p: { flow: string; at: number } | null) => void;
  /** Opens a tool sheet (closing any popover), or closes it with null. */
  openTool: (t: ToolRequest | null) => void;
  /** Opens History and changes (C11) on the entry of step `at` (the latest when left out), and marks it seen. */
  openHistory: (at?: number | null) => void;
  /** ⇧H: opens History on the latest entry, or closes it when it is open. */
  toggleHistory: () => void;
  /** Previews the app at step `v` in place without closing History in the right slot, or returns to now with null. */
  viewStep: (v: { n: number; at: string; turnsAgo?: number; frames?: readonly string[]; restorable?: boolean } | null) => void;
  /** The Viewing banner's Restore to here: asks History to restore to the viewed step when it can (`restorable`). */
  restoreViewing: () => void;
  /** History took the ask (or dropped it): clears `historyRestoreAsk`. */
  takeRestoreAsk: () => void;
}

export type ViewStore = StoreApi<ViewState>;

export function readReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function createViewStore(init: Partial<ViewData> = {}): ViewStore {
  const trace = createCameraTrace();
  return createStore<ViewState>((set) => ({
    popover: null,
    sheet: null,
    settingsSection: "general",
    settingsFocus: null,
    shipCode: false,
    camera: { x: 0, y: 0, zoom: 1 },
    placed: false,
    selection: [],
    selected: null,
    focusedFrame: null,
    selectedNotes: [],
    showComments: readComments(),
    toggleComments: () =>
      set((s) => {
        writeComments(!s.showComments);
        return { showComments: !s.showComments, commentTarget: null };
      }),
    setShowComments: (on) =>
      set((s) => {
        if (s.showComments === on) return s;
        writeComments(on);
        return on ? { showComments: on } : { showComments: on, commentTarget: null };
      }),
    commentTarget: null,
    openComment: (t) =>
      set((s) => {
        if (t && !s.showComments) writeComments(true);
        return { commentTarget: t, ...(t ? { showComments: true } : {}) };
      }),
    // One selection at a time, kept in the setters (one `set`, no render in between): picking a frame, a note or a connector lets go
    // of the drawn layers, and picking layers lets go of those. Frames and layers may be picked together (a marquee, ⇧).
    setSelectedNotes: (ids, keepFrames = false) =>
      set(() => (ids.length && !keepFrames ? { selectedNotes: ids, selected: null, selection: [], drawSelection: [] } : { selectedNotes: ids })),
    draw: null,
    drawLocked: false,
    drawSelection: [],
    // Every change of mode goes through scene/mode.ts. Leaving draw mode keeps the selection (the layer a gesture made
    // stays selected); only the person clears it.
    setDraw: (tool, locked) => set((s) => (tool === null ? leaveDraw(s) : enterDraw(s, tool, locked))),
    endGesture: (keep) => set((s) => endGesture(s, keep)),
    leaveDraw: () => set((s) => leaveDraw(s)),
    toggleDrawLock: () => set((s) => toggleLock(s)),
    setDrawSelection: (refs) => set(refs.length ? { drawSelection: refs, selectedNotes: [], selectedConnector: null } : { drawSelection: refs }),
    pickMany: (frames, layers) =>
      set((s) => ({
        selection: [...frames],
        selected: frames[0] ?? null,
        selectedConnector: null,
        selectedNotes: layers.length ? [] : s.selectedNotes,
        focusedFrame: s.focusedFrame && frames.length === 1 ? frames[0]! : null,
        drawSelection: layers,
      })),
    reducedMotion: readReducedMotion(),
    minimap: false,
    chromeHidden: false,
    depth: "repo",
    allConnectors: readConnectors(),
    hoveredFrame: null,
    dragging: null,
    selectedConnector: null,
    hiddenConnectors: [],
    flow: null,
    playing: null,
    tool: null,
    historyAt: null,
    historySeenAt: Date.now(),
    historyHover: [],
    historyViewing: null,
    historyRestoreAsk: null,
    ...init,
    open: (p) => set((s) => (s.popover === p ? s : { popover: p })),
    toggle: (p) => set((s) => ({ popover: s.popover === p ? null : p })),
    setCamera: (c, kind) =>
      set((s) => {
        if (s.placed && s.camera.x === c.x && s.camera.y === c.y && s.camera.zoom === c.zoom) return s;
        trace.push({ t: traceNow(), kind, from: s.camera, to: c });
        return { camera: c, placed: true };
      }),
    cameraTrace: () => trace.moves(),
    selectMany: (ids) =>
      set((s) =>
        s.selection.length === ids.length && s.selection.every((id, i) => id === ids[i]) && !s.selectedConnector
          ? s
          : { selection: [...ids], selected: ids[0] ?? null, selectedConnector: null, focusedFrame: s.focusedFrame && ids.length === 1 ? ids[0]! : null },
      ),
    select: (id) =>
      set((s) =>
        s.selected === id && s.selection.length === (id ? 1 : 0) && !s.selectedConnector
          ? s
          : {
              selected: id,
              selection: id ? [id] : [],
              selectedConnector: null,
              selectedNotes: [],
              focusedFrame: s.focusedFrame && id ? id : null,
              ...(id ? { drawSelection: [] } : {}),
            },
      ),
    focusFrame: (id) =>
      set((s) => (id === null ? (s.focusedFrame ? { focusedFrame: null } : s) : { focusedFrame: id, selected: id, selection: [id], selectedConnector: null })),
    toggleMinimap: () => set((s) => ({ minimap: !s.minimap })),
    toggleChrome: () => set((s) => (s.chromeHidden ? { chromeHidden: false } : { chromeHidden: true, popover: null })),
    setDepth: (d) => set((s) => (s.depth === d ? s : { depth: d })),
    openHistory: (at) => set({ sheet: "history", popover: null, historyAt: at ?? null, historySeenAt: Date.now() }),
    toggleHistory: () =>
      set((s) => (s.sheet === "history" ? { sheet: null } : { sheet: "history", popover: null, historyAt: null, historySeenAt: Date.now() })),
    openSheet: (id, section, focus) =>
      set((s) => (id ? { sheet: id, popover: null, settingsSection: section ?? s.settingsSection, settingsFocus: focus ?? null } : { sheet: null })),
    clearSettingsFocus: () => set((s) => (s.settingsFocus === null ? s : { settingsFocus: null })),
    setSettingsSection: (section) => set((s) => (s.settingsSection === section ? s : { settingsSection: section })),
    setShipCode: (on) => set((s) => (s.shipCode === on ? s : { shipCode: on })),
    toggleConnectors: () =>
      set((s) => {
        writeConnectors(!s.allConnectors);
        return { allConnectors: !s.allConnectors };
      }),
    setHoveredFrame: (id) => set((s) => (s.hoveredFrame === id ? s : { hoveredFrame: id })),
    viewStep: (v) => set(() => (v ? { historyViewing: v, historyHover: [] } : { historyViewing: null })),
    restoreViewing: () => set((s) => (s.historyViewing?.restorable ? { historyRestoreAsk: s.historyViewing.n } : s)),
    takeRestoreAsk: () => set((s) => (s.historyRestoreAsk === null ? s : { historyRestoreAsk: null })),
    setHistoryHover: (ids) => set((s) => (!ids.length && !s.historyHover.length ? s : { historyHover: ids })),
    setDragging: (d) => set((s) => (!d && !s.dragging ? s : { dragging: d })),
    selectConnector: (id) =>
      set((s) =>
        s.selectedConnector === id ? s : id ? { selectedConnector: id, selected: null, selection: [], drawSelection: [] } : { selectedConnector: null },
      ),
    hideConnector: (id) =>
      set((s) => ({
        hiddenConnectors: s.hiddenConnectors.includes(id) ? s.hiddenConnectors : [...s.hiddenConnectors, id],
        selectedConnector: s.selectedConnector === id ? null : s.selectedConnector,
      })),
    showHiddenConnectors: () => set((s) => (s.hiddenConnectors.length ? { hiddenConnectors: [] } : s)),
    pickFlow: (id) => set((s) => ({ flow: id === s.flow ? null : id })),
    openTool: (t) => set((s) => (t ? { tool: t, popover: null } : s.tool ? { tool: null } : s)),
    play: (p) => set((s) => (p === null ? (s.playing ? { playing: null } : s) : { playing: { ...p }, flow: p.flow })),
  }));
}

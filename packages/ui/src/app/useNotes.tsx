import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DesignerNoteInfo, InspaApi } from "../api.js";
import type { ComponentView } from "../components.js";
import { markerNotes, NotesSection, type NoteDraft } from "../Notes.js";
import { pathPart, routeOf } from "../pages.js";
import type { AppCommandContext } from "../palette/index.js";
import { type InspaMessage, PROTOCOL_VERSION, type Selection, type UiToOverlayMessage } from "../protocol.js";
import type { CanvasMode } from "../shell/CanvasArea.js";
import type { RightTab } from "../shell/RightPanel.js";
import type { FrameReadyHandler, MessageHandlers, ShortcutHandlers } from "./dispatch.js";

/**
 * Designer notes pinned to elements (#290, #299): the notes, the Note tool, the canvas markers
 * and the Notes section of History.
 */
export function useNotes({
  api,
  sessionId,
  handoffOpen,
  appUrl,
  componentView,
  route,
  routeField,
  send,
  sendTo,
  broadcast,
  mode,
  chooseMode,
  showRight,
  selection,
  multiOn,
  openRoute,
  selectSite,
  onTask,
}: {
  api: InspaApi;
  sessionId: string | null;
  /** The handoff sheet is open: it lists the notes, so they are read again. */
  handoffOpen: boolean;
  appUrl: string | null | undefined;
  componentView: ComponentView | null;
  route: string | null;
  routeField: () => { route?: string };
  send: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  broadcast: (msg: UiToOverlayMessage) => void;
  mode: CanvasMode;
  chooseMode: (next: CanvasMode, keep?: boolean) => void;
  showRight: (t: RightTab) => void;
  selection: Selection | null;
  multiOn: boolean;
  openRoute: (path: string) => void;
  selectSite: (src: string) => void;
  /** Review (Ink v8): "Make it a task" puts the note's text in the composer, with its element selected. */
  onTask?: (text: string) => void;
}) {
  // Designer notes pinned to elements (#290, #299): numbered markers on the canvas, a Notes
  // section in History, a ticked list in the handoff sheet. Reloaded when the session changes
  // (a new session starts with none) and when the handoff sheet opens.
  const notesApi = !!(api.listNotes && api.addNote);
  const notesApiRef = useRef(notesApi);
  notesApiRef.current = notesApi;
  const [notes, setNotes] = useState<DesignerNoteInfo[]>([]);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const setNotesIfChanged = useCallback(
    (next: DesignerNoteInfo[]) => setNotes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next)),
    [],
  );
  useEffect(() => {
    if (!api.listNotes) return;
    let live = true;
    api.listNotes().then(
      (n) => live && setNotesIfChanged(n),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [handoffOpen, api, sessionId, setNotesIfChanged]);
  /** The Note tool (#299) is on: the next click on the canvas picks the note's element. */
  const [noteTool, setNoteTool] = useState(false);
  const noteToolRef = useRef(false);
  noteToolRef.current = noteTool;
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  /** The latest `inspa:note-markers`, re-sent to every frame that (re)loads. */
  const noteMarkersRef = useRef<UiToOverlayMessage>({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [] });
  /** Handles `inspa:page-srcs` (detached notes, jump to a note on another page). */
  const pageSrcsRef = useRef<(srcs: string[], url: string) => void>(() => {});
  // ── Designer notes (#299) ──
  const noteMarkers = useMemo(
    () => (componentView ? [] : markerNotes(notes, route).map(({ id, n, src }) => ({ id, n, src }))),
    [notes, route, componentView],
  );
  const noteMarkersSig = JSON.stringify(noteMarkers);
  useEffect(() => {
    const msg: UiToOverlayMessage = { type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: JSON.parse(noteMarkersSig) };
    noteMarkersRef.current = msg;
    if (notesApi) broadcast(msg);
  }, [noteMarkersSig, notesApi, broadcast]);
  const lastNoteSync = useRef("");
  /** A note on another page to select once that page has rendered. */
  const noteJump = useRef<{ src: string; route: string } | null>(null);
  pageSrcsRef.current = (srcs, url) => {
    const r = routeOf(url);
    if (!r || r.startsWith("/__inspa")) return;
    const jump = noteJump.current;
    if (jump && pathPart(jump.route) === pathPart(r) && srcs.some((x) => x === jump.src || x.startsWith(`${jump.src}:`))) {
      noteJump.current = null;
      send({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: jump.src });
    }
    // After every reload / hot update: which notes' elements are gone (detached) or back.
    if (!api.syncNotes || !notesRef.current.length) return;
    const key = `${r}|${notesRef.current.map((x) => x.id).join(",")}|${srcs.join("\n")}`;
    if (key === lastNoteSync.current) return;
    lastNoteSync.current = key;
    api.syncNotes(srcs, r).then(setNotesIfChanged, () => {});
  };
  const noteToolOn = notesApi && !!appUrl && !componentView;
  const stopNoteTool = () => {
    setNoteTool(false);
    setNoteDraft(null);
  };
  const toggleNoteTool = () => {
    if (noteTool) return stopNoteTool();
    if (!noteToolOn) return;
    setNoteTool(true);
    setNoteError(null);
    if (mode === "off") chooseMode("edit", true);
    showRight("review");
    // Something is selected already: the note goes on it (a click on another element moves it).
    setNoteDraft(selection && !multiOn ? { src: selection.src, ...(selection.component ? { component: selection.component } : {}) } : null);
  };
  const addNote = async (text: string): Promise<boolean> => {
    if (!api.addNote || !noteDraft) return false;
    setNoteBusy(true);
    setNoteError(null);
    try {
      setNotesIfChanged(await api.addNote({ src: noteDraft.src, text, ...(noteDraft.component ? { component: noteDraft.component } : {}), ...routeField() }));
      stopNoteTool();
      return true;
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setNoteBusy(false);
    }
  };
  const updateNote = async (id: string, text: string): Promise<boolean> => {
    if (!api.updateNote) return false;
    setNoteBusy(true);
    setNoteError(null);
    try {
      setNotesIfChanged(await api.updateNote(id, text));
      return true;
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setNoteBusy(false);
    }
  };
  const deleteNote = async (id: string) => {
    if (!api.deleteNote) return;
    setNoteBusy(true);
    setNoteError(null);
    try {
      setNotesIfChanged(await api.deleteNote(id));
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setNoteBusy(false);
    }
  };
  const resolveNote = async (id: string, resolved: boolean) => {
    if (!api.resolveNote) return;
    setNoteBusy(true);
    setNoteError(null);
    try {
      setNotesIfChanged(await api.resolveNote(id, resolved));
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setNoteBusy(false);
    }
  };
  const jumpToNote = (note: DesignerNoteInfo) => {
    if (note.route && route && pathPart(note.route) !== pathPart(route)) {
      noteJump.current = { src: note.src, route: note.route };
      openRoute(note.route);
      return;
    }
    selectSite(note.src);
  };
  const notesSection = notesApi ? (
    <NotesSection
      notes={notes}
      tool={noteTool}
      draft={noteDraft}
      busy={noteBusy}
      error={noteError}
      onAdd={addNote}
      onCancel={stopNoteTool}
      onUpdate={updateNote}
      onDelete={(id) => void deleteNote(id)}
      currentRoute={componentView ? null : route}
      {...(appUrl && !componentView ? { onJump: jumpToNote } : {})}
      {...(api.resolveNote ? { onResolve: (id: string, resolved: boolean) => void resolveNote(id, resolved) } : {})}
      {...(onTask && appUrl && !componentView
        ? {
            onTask: (note: DesignerNoteInfo) => {
              jumpToNote(note);
              onTask(note.text);
            },
          }
        : {})}
    />
  ) : null;
  /** `inspa:select` with the Note tool on: the clicked element is the note's. */
  const noteSelected = (msg: Extract<InspaMessage, { type: "inspa:select" }>) => {
    // The Note tool (#299): the clicked element is the note's.
    if (noteToolRef.current && !msg.restored) setNoteDraft({ src: msg.src, ...(msg.component ? { component: msg.component } : {}) });
  };
  const onMessage = {
    "inspa:page-srcs": (msg) => {
      if (Array.isArray(msg.srcs)) pageSrcsRef.current(msg.srcs.filter((x) => typeof x === "string"), String(msg.url ?? ""));
    },
  } satisfies MessageHandlers;
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    // Designer-note markers (#299); the overlay answers with the page's srcs (detached notes).
    if (notesApiRef.current) sendTo(source, noteMarkersRef.current);
  };
  const shortcuts = {
    "note": () => {
      if (!noteToolOn && !noteTool) return false;
      toggleNoteTool();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    notesEnabled: notesApi,
    noteToolActive: noteTool,
    noteToolAvailable: noteToolOn,
    toggleNoteTool,
  } satisfies Partial<AppCommandContext>;
  return { notes, notesApi, noteTool, noteToolOn, toggleNoteTool, setNoteDraft, notesSection, noteSelected, onMessage, onFrameReady, shortcuts, commands };
}

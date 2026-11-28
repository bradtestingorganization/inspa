/**
 * Designer notes (#299) and saved review threads (#941): `inspa:note-markers` puts a numbered
 * marker on each note's element and reports the page's srcs (`inspa:page-srcs`);
 * `inspa:anchors` re-attaches saved thread pins to their elements (../anchors.ts) and reports
 * found / missing (`inspa:anchors-result`). Both are re-found after DOM changes.
 *
 * client.ts calls `render` on every overlay frame and `schedule` after DOM changes.
 */
import { LOCK_ACCENT, MAX_NOTE_MARKERS, NOTES_SETTLE_MS, NOTE_ACCENT, OVERLAY_ATTRIBUTE, PIN_TEXT_MAX, THREAD_ACCENT } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { type AnchorsResultMessage, MAX_THREAD_ANCHORS, type NoteMarker, PROTOCOL_VERSION, type ThreadAnchor } from "../protocol.js";
import { findNoteElement, findThreadElements, pageSrcs, stampedElements } from "../selection-key.js";

export type Notes = ReturnType<typeof installNotes>;

export function installNotes({ win, doc, layer, post, schedule }: OverlayContext) {
  // Designer notes (#299): numbered markers on the notes' elements, and the page's srcs for the UI.
  let noteMarkers: NoteMarker[] = [];
  let noteOrigin: string | null = null;
  let noteEls: Array<Element | null> = [];
  let noteSrcsSig = "";
  let notesTimer: ReturnType<typeof setTimeout> | undefined;
  const noteBadges: HTMLDivElement[] = [];
  // Saved review threads (#941): pins re-attached to their elements, and found/missing for the viewer.
  let threadAnchors: ThreadAnchor[] = [];
  let anchorOrigin: string | null = null;
  let anchorEls: Array<Element | null> = [];
  let anchorsSig = "";
  const anchorBadges: HTMLDivElement[] = [];
  // Locks (Ink v8): a dashed outline and a "Locked" tag on each element the designer locked from the agent.
  let lockSrcs: string[] = [];
  let lockEls: Array<Element | null> = [];
  const lockBoxes: HTMLDivElement[] = [];

  /** Re-find each note's element and tell the UI which srcs the page has now (#299). */
  function refreshNotes(force = false) {
    if (notesTimer !== undefined) clearTimeout(notesTimer);
    notesTimer = undefined;
    noteEls = noteMarkers.map((m) => findNoteElement(doc, m.src));
    lockEls = lockSrcs.map((src) => findNoteElement(doc, src));
    refreshAnchors(force);
    if (noteOrigin) {
      const srcs = pageSrcs(doc);
      const sig = srcs.join("\n");
      if (srcs.length && (force || sig !== noteSrcsSig)) {
        noteSrcsSig = sig;
        post({ type: "inspa:page-srcs", version: PROTOCOL_VERSION, url: String(win.location?.href ?? ""), srcs }, noteOrigin);
      }
    }
    schedule();
  }

  function scheduleNotes() {
    if (!noteOrigin && !noteMarkers.length && !anchorOrigin && !lockSrcs.length) return;
    if (notesTimer !== undefined) clearTimeout(notesTimer);
    notesTimer = setTimeout(() => refreshNotes(), NOTES_SETTLE_MS);
  }

  /** Re-find each saved thread's element (#941) and tell the asker when found/missing changed. */
  function refreshAnchors(force = false) {
    if (!anchorOrigin) return;
    const found = findThreadElements(doc, threadAnchors);
    anchorEls = found.map((f) => f?.el ?? null);
    const result: AnchorsResultMessage = {
      type: "inspa:anchors-result",
      version: PROTOCOL_VERSION,
      url: String(win.location?.href ?? ""),
      found: [],
      missing: [],
    };
    threadAnchors.forEach((a, i) => {
      const f = found[i];
      if (f) result.found.push({ id: a.id, by: f.by, confidence: f.confidence });
      else result.missing.push(a.id);
    });
    const sig = JSON.stringify([result.url, result.found, result.missing]);
    // An empty page is still rendering: don't report every thread missing yet (like page-srcs).
    if ((force || sig !== anchorsSig) && (!result.missing.length || stampedElements(doc).length)) {
      anchorsSig = sig;
      post(result, anchorOrigin);
    }
  }

  /** One numbered pin on each saved thread's element (#941), where the reviewer clicked on it. */
  function renderAnchors() {
    while (anchorBadges.length < threadAnchors.length) {
      const b = doc.createElement("div");
      b.setAttribute(OVERLAY_ATTRIBUTE, "thread-pin");
      layer.append(b);
      anchorBadges.push(b);
    }
    anchorBadges.forEach((badge, i) => {
      const a = threadAnchors[i];
      const el = anchorEls[i] ?? null;
      const r = a && el && el.isConnected ? el.getBoundingClientRect() : null;
      if (!a || !r) {
        badge.style.display = "none";
        badge.removeAttribute("data-thread-id");
        return;
      }
      badge.setAttribute("data-thread-id", a.id);
      badge.setAttribute("data-thread-n", String(a.n));
      badge.textContent = String(a.n);
      const px = a.position ? a.position.x : 0;
      const py = a.position ? a.position.y : 0;
      const left = Math.max(0, r.left + px * r.width - 9);
      const top = Math.max(0, r.top + py * r.height - 9);
      badge.style.cssText = `position:absolute;display:block;pointer-events:none;min-width:18px;height:18px;box-sizing:border-box;padding:0 5px;border-radius:9px 9px 9px 2px;background:${THREAD_ACCENT};color:#fff;font:700 11px/18px ui-sans-serif,system-ui,sans-serif;text-align:center;left:${left}px;top:${top}px;box-shadow:0 0 0 2px #fff,0 1px 3px rgba(0,0,0,.3);`;
    });
  }

  /** A dashed outline and a "Locked" tag on each locked element (Ink v8). */
  function renderLocks() {
    while (lockBoxes.length < lockSrcs.length) {
      const b = doc.createElement("div");
      b.setAttribute(OVERLAY_ATTRIBUTE, "lock-marker");
      const tag = doc.createElement("span");
      tag.textContent = "Locked";
      tag.style.cssText = `position:absolute;right:-1px;top:-20px;height:18px;padding:0 6px;border-radius:4px;background:#fff;color:${LOCK_ACCENT};font:500 10px/18px ui-sans-serif,system-ui,sans-serif;box-shadow:0 1px 2px rgba(0,0,0,.15);white-space:nowrap;`;
      b.append(tag);
      layer.append(b);
      lockBoxes.push(b);
    }
    lockBoxes.forEach((box, i) => {
      const src = lockSrcs[i];
      let el = lockEls[i] ?? null;
      if (src && el && !el.isConnected) el = lockEls[i] = findNoteElement(doc, src);
      const r = src && el ? el.getBoundingClientRect() : null;
      if (!src || !r) {
        box.style.display = "none";
        box.removeAttribute("data-lock-src");
        return;
      }
      box.setAttribute("data-lock-src", src);
      box.style.cssText = `position:absolute;display:block;pointer-events:none;box-sizing:border-box;border:1.5px dashed ${LOCK_ACCENT};border-radius:3px;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;height:${r.height + 4}px;`;
    });
  }

  /** One numbered marker at the top-left corner of each note's element (#299). */
  function renderNotes() {
    while (noteBadges.length < noteMarkers.length) {
      const b = doc.createElement("div");
      b.setAttribute(OVERLAY_ATTRIBUTE, "note-marker");
      layer.append(b);
      noteBadges.push(b);
    }
    noteBadges.forEach((badge, i) => {
      const m = noteMarkers[i];
      let el = noteEls[i] ?? null;
      if (m && el && !el.isConnected) el = noteEls[i] = findNoteElement(doc, m.src);
      const r = m && el ? el.getBoundingClientRect() : null;
      if (!m || !r) {
        badge.style.display = "none";
        badge.removeAttribute("data-note-id");
        return;
      }
      badge.setAttribute("data-note-id", m.id);
      badge.setAttribute("data-note-n", String(m.n));
      badge.textContent = String(m.n);
      const left = Math.max(0, r.left - 9);
      const top = Math.max(0, r.top - 9);
      badge.style.cssText = `position:absolute;display:block;pointer-events:none;min-width:18px;height:18px;box-sizing:border-box;padding:0 5px;border-radius:9px 9px 9px 2px;background:${NOTE_ACCENT};color:#fff;font:700 11px/18px ui-sans-serif,system-ui,sans-serif;text-align:center;left:${left}px;top:${top}px;box-shadow:0 0 0 2px #fff,0 1px 3px rgba(0,0,0,.3);`;
    });
  }

  const onMessage: MessageHandlers = {
    "inspa:note-markers": (data, e) => {
      // The page's srcs go to a real origin only, like inspect answers.
      if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
      noteOrigin = e.origin;
      noteMarkers = (Array.isArray(data.notes) ? data.notes : [])
        .filter((m): m is NoteMarker => !!m && typeof m.id === "string" && typeof m.src === "string" && Number.isFinite(Number(m.n)))
        .slice(0, MAX_NOTE_MARKERS)
        .map((m) => ({ id: m.id, n: Number(m.n), src: m.src }));
      refreshNotes(true);
    },
    "inspa:lock-markers": (data) => {
      lockSrcs = (Array.isArray(data.locks) ? data.locks : []).filter((l): l is string => typeof l === "string" && !!l).slice(0, MAX_NOTE_MARKERS);
      refreshNotes(true);
    },
    "inspa:anchors": (data, e) => {
      // Only ids and match kinds go back, but still only to a real origin.
      if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
      anchorOrigin = e.origin;
      const str = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
      const frac = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
      threadAnchors = (Array.isArray(data.anchors) ? data.anchors : [])
        .filter((a): a is ThreadAnchor => !!a && typeof a.id === "string" && !!a.id && Number.isFinite(Number(a.n)))
        .slice(0, MAX_THREAD_ANCHORS)
        .map((a) => ({
          id: a.id.slice(0, 100),
          n: Number(a.n),
          src: str(a.src, 300),
          component: str(a.component, 200),
          cssPath: str(a.cssPath, 300),
          text: str(a.text, PIN_TEXT_MAX),
          position: a.position && typeof a.position === "object" ? { x: frac(a.position.x), y: frac(a.position.y) } : null,
        }));
      refreshAnchors(true);
      schedule();
    },
  };

  return {
    onMessage,
    render() {
      renderNotes();
      renderAnchors();
      renderLocks();
    },
    /** The DOM changed: re-find the notes' and threads' elements once things settle. */
    schedule: scheduleNotes,
    dispose() {
      if (notesTimer !== undefined) clearTimeout(notesTimer);
    },
  };
}

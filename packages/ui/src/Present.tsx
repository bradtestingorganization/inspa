/**
 * Present mode (#331): a flow's screens, one at a time, full screen, with every Inspa tool off.
 * The frame loads the screen's route with `?__inspa_present=1` (and its data state), and is sent
 * `inspa:present` on every load, so the overlay takes itself out of the page: no outlines,
 * selection, prompt or edit tools, and nothing here can edit code. The app stays clickable (a
 * clickable prototype); **Lock** puts a shield over it for scripted demos.
 *
 * ←/→ and space step through the flow, a click on the progress bar jumps, `N` toggles the
 * presenter-only notes (the screen's designer notes, #290/#299), `L` toggles Lock, Esc exits.
 * The frame forwards Esc, ←/→ and N when focus is inside the app (`inspa:key`).
 */
import { useEffect, useRef, useState } from "react";
import type { DesignerNoteInfo } from "./api.js";
import { presentRoute, type Screen, screenTitle } from "./canvasModel.js";
import { pathPart } from "./pages.js";
import { type DataStates, parseDataStates, PROTOCOL_VERSION } from "./protocol.js";

export interface PresentProps {
  name: string;
  screens: Screen[];
  /** The design session's app, and the base branch's (#386) for screens on `main`. */
  appUrl: string | null | undefined;
  mainUrl?: string | null;
  /** The app's declared data states, if a canvas frame reported them already. */
  dataStates?: DataStates | null;
  /** Designer notes (#290/#299); the presented screen's (by route) show in the notes panel. */
  notes?: DesignerNoteInfo[];
  start?: number;
  onExit: () => void;
}

function urlFor(base: string, route: string): string {
  try {
    return new URL(route, base).toString();
  } catch {
    return base;
  }
}

/** The notes for a screen: made on its page (or on no known page). */
export function screenNotes(notes: DesignerNoteInfo[], s: Screen): DesignerNoteInfo[] {
  const route = pathPart(s.route);
  return notes.filter((n) => !n.route || pathPart(n.route) === route);
}

export function Present({ name, screens, appUrl, mainUrl, dataStates: declIn = null, notes = [], start = 0, onExit }: PresentProps) {
  const [index, setIndex] = useState(() => Math.min(Math.max(0, start), Math.max(0, screens.length - 1)));
  const [locked, setLocked] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [decl, setDecl] = useState<DataStates | null>(declIn);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const screen = screens[index];
  const count = screens.length;

  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const go = (i: number) => setIndex(Math.min(Math.max(0, i), count - 1));
  const keyRef = useRef<(key: string) => boolean>(() => false);
  keyRef.current = (key: string) => {
    if (key === "Escape") exitRef.current();
    else if (key === "ArrowRight" || key === " ") go(index + 1);
    else if (key === "ArrowLeft") go(index - 1);
    else if (key === "n" || key === "N") setNotesOpen((o) => !o);
    else if (key === "l" || key === "L") setLocked((l) => !l);
    else return false;
    return true;
  };

  // Real full screen where the browser allows it; leaving it (the browser's own Esc) leaves Present.
  useEffect(() => {
    const el = root.current;
    let entered = false;
    const onChange = () => {
      if (document.fullscreenElement === el) entered = true;
      else if (entered) exitRef.current();
    };
    document.addEventListener("fullscreenchange", onChange);
    el?.requestFullscreen?.().catch(() => undefined);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (el && document.fullscreenElement === el) void document.exitFullscreen?.().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    root.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== root.current && t.tagName === "BUTTON" && (e.key === " " || e.key === "Enter")) return;
      if (keyRef.current(e.key)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The presented frame: on every load turn its overlay to Present mode, force the theme, and
  // take the presenter's keys it forwards.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const msg = e.data as { type?: unknown; version?: unknown; dataStates?: unknown; key?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION) return;
      const win = e.source as Window;
      if (msg.type === "inspa:ready") {
        win.postMessage({ type: "inspa:present", version: PROTOCOL_VERSION, on: true }, "*");
        win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
        const theme = screens[index]?.theme;
        if (theme) win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme }, "*");
        const d = parseDataStates(msg.dataStates);
        if (d) setDecl((cur) => (JSON.stringify(cur) === JSON.stringify(d) ? cur : d));
      } else if (msg.type === "inspa:key" && typeof msg.key === "string") {
        keyRef.current(msg.key);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [screens, index]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const base = screen?.branch === "main" ? mainUrl : appUrl;
  const scale = screen && size.w > 0 && size.h > 0 ? Math.min(1, size.w / screen.w, size.h / screen.h) : 1;
  const mine = screen ? screenNotes(notes, screen) : [];
  const label = screen ? screenTitle(screen) : "";

  return (
    <div ref={root} className="ip-present" role="dialog" aria-modal="true" aria-label={`Presenting ${name}`} data-testid="present" tabIndex={-1}>
      <div ref={stage} className="ip-present-stage">
        {!screen ? (
          <p className="ip-present-empty">This flow has no screens yet. Press Esc to go back.</p>
        ) : !base ? (
          <p className="ip-present-empty" data-testid="present-unavailable">
            {screen.branch === "main" ? "The main app isn't running. Start it from the canvas, then present again." : "The app isn't running."}
          </p>
        ) : (
          <div className="ip-present-box" style={{ width: screen.w * scale, height: screen.h * scale }}>
            <iframe
              key={`${screen.id}:${index}`}
              ref={frame}
              className="ip-present-frame"
              data-testid="present-frame"
              data-screen={screen.id}
              title={`Presenting ${label}`}
              src={urlFor(base, presentRoute(screen, decl))}
              style={{ width: screen.w, height: screen.h, transform: `scale(${scale})` }}
            />
            {locked && <div className="ip-present-shield" data-testid="present-shield" title="Locked: clicks don't reach the app (L to unlock)" />}
          </div>
        )}
      </div>
      {notesOpen && (
        <aside className="ip-present-notes" aria-label="Presenter notes" data-testid="present-notes">
          <h2>Notes · {label}</h2>
          {mine.length ? (
            <ol>
              {mine.map((n) => (
                <li key={n.id}>{n.text}</li>
              ))}
            </ol>
          ) : (
            <p className="ip-present-muted">No notes on this screen.</p>
          )}
        </aside>
      )}
      {/* Buttons here don't take focus, so space and the arrows keep moving through the flow. */}
      <div className="ip-present-hud" data-testid="present-hud" onMouseDown={(e) => e.preventDefault()}>
        <div className="ip-present-progress" role="group" aria-label="Flow progress">
          {screens.map((s, i) => (
            <button
              key={s.id}
              type="button"
              className="ip-present-step"
              aria-label={`Go to ${i + 1}: ${screenTitle(s)}`}
              aria-current={i === index ? "step" : undefined}
              data-done={i <= index || undefined}
              onClick={() => go(i)}
            />
          ))}
        </div>
        <span className="ip-present-where" data-testid="present-indicator">
          {count ? `${index + 1} / ${count}` : "0 / 0"}
          {label ? ` · ${label}` : ""}
        </span>
        <span className="ip-present-spacer" />
        <button type="button" className="ip-present-btn" aria-pressed={locked} onClick={() => setLocked((l) => !l)} title="Block clicks into the app (L)">
          {locked ? "Locked" : "Lock"}
        </button>
        <button type="button" className="ip-present-btn" aria-pressed={notesOpen} onClick={() => setNotesOpen((o) => !o)} title="Presenter notes (N)">
          Notes{notes.length ? ` (${mine.length})` : ""}
        </button>
        <button type="button" className="ip-present-btn" onClick={onExit} title="Back to the canvas (Esc)">
          Exit
        </button>
      </div>
    </div>
  );
}

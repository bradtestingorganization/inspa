/**
 * Present (master doc › E05 Flow, FR-14 › Play; classic Present.tsx): walks the picked flow full-window, like a
 * prototype. Each step is its screen, live and usable: the real app at the screen's route, loaded with the Present flag
 * (presentSrc.ts) so the overlay takes itself out of the page. The app keeps its own size (the frame's), scaled down to
 * fit and never up.
 *
 * → and Space step, ← steps back, held at the ends (playStep); `N` shows the presenter's notes (the canvas notes
 * anchored to the screen), `L` locks the app behind a shield for scripted demos, Esc or Close goes back to the canvas
 * with the flow still picked. The progress dots jump. Where the browser allows it the window goes full screen, and
 * leaving that leaves Present. The keys are taken in the capture phase, so the canvas's own keys never fire under it,
 * and the frame forwards Esc, the arrows, N and L when focus is inside the app (`inspa:key`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { playStep } from "../flow/flows.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { FROM_PREFIX, playFromHere, presentSrc } from "./presentSrc.js";
import "./present.css";

export function Present() {
  const view = useViewApi();
  const playing = useView((s) => s.playing);
  const flows = useDoc((s) => s.flows);
  const arrows = useDoc((s) => s.arrows);
  const frames = useDoc((s) => s.frames);
  const notes = useDoc((s) => s.notes);
  const [locked, setLocked] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const frameEl = useRef<HTMLIFrameElement>(null);

  const flowId = playing?.flow;
  const flow = useMemo(
    () => (flowId ? (flowId.startsWith(FROM_PREFIX) ? playFromHere(arrows, flowId.slice(FROM_PREFIX.length)) : flows.find((f) => f.id === flowId)) : undefined),
    [flowId, flows, arrows],
  );
  const count = flow?.steps.length ?? 0;
  const at = playing ? Math.min(playing.at, Math.max(0, count - 1)) : 0;
  const frame = flow ? frames.find((f) => f.id === flow.steps[at]) : undefined;

  // The keys, read fresh on every press.
  const key = useRef<(k: string) => boolean>(() => false);
  key.current = (k) => {
    if (!flow || !flowId) return false;
    if (k === "ArrowRight" || k === " ") view.getState().play({ flow: flowId, at: playStep(flow, at, "ArrowRight") });
    else if (k === "ArrowLeft") view.getState().play({ flow: flowId, at: playStep(flow, at, "ArrowLeft") });
    else if (k === "Escape") view.getState().play(null);
    else if (k === "n" || k === "N") setNotesOpen((o) => !o);
    else if (k === "l" || k === "L") setLocked((l) => !l);
    else return false;
    return true;
  };
  const playingNow = !!flow && count > 0;
  useEffect(() => {
    if (!playingNow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // A focused button keeps Space and Enter; the arrows and Esc still walk the flow.
      const t = e.target as HTMLElement | null;
      if (t?.tagName === "BUTTON" && (e.key === " " || e.key === "Enter")) return;
      if (key.current(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [playingNow]);

  // Real full screen where the browser allows it; leaving it (the browser's own Esc) leaves Present.
  useEffect(() => {
    const el = root.current;
    if (!playingNow || !el) return;
    let entered = false;
    const onChange = () => {
      if (document.fullscreenElement === el) entered = true;
      else if (entered) view.getState().play(null);
    };
    document.addEventListener("fullscreenchange", onChange);
    el.requestFullscreen?.().catch(() => undefined);
    el.focus();
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement === el) void document.exitFullscreen?.().catch(() => undefined);
    };
  }, [playingNow, view]);

  // The presented frame: on every load turn its overlay to Present mode, and take the presenter's keys it forwards.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frameEl.current?.contentWindow;
      if (!win || e.source !== win) return;
      const m = e.data as { type?: unknown; version?: unknown; key?: unknown } | null;
      if (!m || typeof m !== "object" || m.version !== PROTOCOL_VERSION) return;
      if (m.type === "inspa:ready") {
        win.postMessage({ type: "inspa:present", version: PROTOCOL_VERSION, on: true }, "*");
        win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
      } else if (m.type === "inspa:key" && typeof m.key === "string") key.current(m.key);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [playingNow]);

  if (!flowId || !flow || !count) return null;
  const go = (i: number) => view.getState().play({ flow: flowId, at: Math.min(count - 1, Math.max(0, i)) });
  const mine = frame ? notes.filter((n) => n.anchor?.frame === frame.id) : [];
  const scale = frame && size.w > 0 && size.h > 0 ? Math.min(1, size.w / frame.w, size.h / frame.h) : 1;
  const label = frame?.name ?? "Missing screen";

  return (
    <div ref={root} className="ed-play" role="dialog" aria-modal="true" aria-label={`Presenting ${flow.name}`} data-testid="flow-play" tabIndex={-1}>
      <div ref={stage} className="ed-play-stage">
        {frame?.src ? (
          <div className="ed-play-box" style={{ width: frame.w * scale, height: frame.h * scale }}>
            <iframe
              key={`${frame.id}:${at}`}
              ref={frameEl}
              className="ed-play-frame"
              title={`Presenting ${label}`}
              src={presentSrc(frame.src)}
              data-testid="flow-play-frame"
              data-screen={frame.id}
              style={{ width: frame.w, height: frame.h, transform: `scale(${scale})` }}
            />
            {locked && <div className="ed-play-shield" data-testid="flow-play-shield" title="Locked: clicks don't reach the app (L to unlock)" />}
          </div>
        ) : (
          <div className="ed-play-empty">
            <b>{label}</b>
            <span>{frame ? "Not running yet: start the app to play this step." : "This screen is no longer on the canvas."}</span>
          </div>
        )}
        {notesOpen && (
          <aside className="ed-play-notes" aria-label="Presenter notes" data-testid="flow-play-notes">
            <h2>Notes · {label}</h2>
            {mine.length ? (
              <ol>
                {mine.map((n) => (
                  <li key={n.id}>{n.text}</li>
                ))}
              </ol>
            ) : (
              <p className="ed-quiet">No notes on this screen.</p>
            )}
          </aside>
        )}
      </div>
      {/* The bar's buttons don't take focus on a press, so space and the arrows keep walking the flow. */}
      <div className="ed-play-bar" data-testid="flow-play-bar" onMouseDown={(e) => e.preventDefault()}>
        <b className="ed-play-name">{flow.name}</b>
        <div className="ed-play-dots" role="group" aria-label="Flow progress">
          {flow.steps.map((id, i) => (
            <button
              key={`${id}:${i}`}
              type="button"
              className="ed-play-dot"
              aria-label={`Go to ${i + 1}: ${frames.find((f) => f.id === id)?.name ?? "Missing screen"}`}
              aria-current={i === at ? "step" : undefined}
              data-done={i <= at ? "" : undefined}
              onClick={() => go(i)}
            />
          ))}
        </div>
        <span className="ed-play-step" data-testid="flow-play-step" aria-live="polite">
          {at + 1} of {count} · {label}
        </span>
        <span className="ed-play-nav">
          <button type="button" className="v-tb" aria-label="Previous step" title="Previous step (←)" disabled={at === 0} onClick={() => go(at - 1)}>
            ←
          </button>
          <button type="button" className="v-tb" aria-label="Next step" title="Next step (→)" disabled={at === count - 1} onClick={() => go(at + 1)}>
            →
          </button>
          <button type="button" className="v-tb" aria-pressed={locked} title="Block clicks into the app (L)" onClick={() => setLocked((l) => !l)}>
            {locked ? "Locked" : "Lock"}
          </button>
          <button type="button" className="v-tb" aria-pressed={notesOpen} title="Presenter notes (N)" onClick={() => setNotesOpen((o) => !o)}>
            Notes{mine.length ? ` ${mine.length}` : ""}
          </button>
          <button type="button" className="v-tb" title="Back to the canvas (Esc)" data-testid="flow-play-close" onClick={() => view.getState().play(null)}>
            Close
          </button>
        </span>
      </div>
    </div>
  );
}

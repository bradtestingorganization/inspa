/**
 * Record a flow in Interact mode (master doc › E05 Flow, FR-14: "Make one: select frames in order and New flow, or
 * record one in Interact mode"). While Interact is on, a quiet bar under the Interact banner offers Record a flow.
 * Recording, each frame's navigation (the in-frame overlay's `inspa:route`, or `inspa:ready` after a full load) adds
 * the screen it arrived at (recorder.ts), and the bar counts the steps. Stop asks for a name inline: Enter saves the
 * flow through the host's `newFlow` (it lands in `inspa/canvas.json`, as + New does) and picks it; Escape drops it.
 *
 * It listens on its own bridge per live frame while recording, as the background checks do, so the overlay layer is
 * left alone. Without a `newFlow` command, or outside the editor's overlay store, it draws nothing.
 */
import { useContext, useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { OverlayContext } from "../overlay/selection.js";
import { useCommands, useDoc, useViewApi } from "../stores.js";
import { newFlow as makeFlow, type Flow } from "./flows.js";
import { recordedFlowId, recordNavigation } from "./recorder.js";

/** Read when no overlay store is above (a canvas mounted alone): Interact is then never on. */
const NO_OVERLAY = createStore(() => ({ interact: false, setInteract: (_on: boolean) => undefined }));

type Phase = { at: "idle" } | { at: "recording"; steps: string[] } | { at: "naming"; steps: string[] };

/** A frame's iframe by the frame's id (as layers/LayersPanel.tsx's iframeOf, without pulling that panel in here). */
function iframeOf(id: string): HTMLIFrameElement | null {
  for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
  return null;
}

/** Reads only Interact while the bar is hidden, so the canvas pays nothing for the recorder until it shows. */
export function FlowRecorder() {
  const overlay = useContext(OverlayContext);
  const interact = useStore(overlay ?? NO_OVERLAY, (s) => s.interact);
  const { newFlow } = useCommands();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  // Leaving Interact stops a recording: what was walked so far is offered for a name, or dropped when it is one screen.
  useEffect(() => {
    if (interact) return;
    setPhase((p) => (p.at === "recording" ? (p.steps.length >= 2 ? { at: "naming", steps: p.steps } : { at: "idle" }) : p));
  }, [interact]);
  if (!newFlow || !overlay || (!interact && phase.at !== "naming")) return null;
  return <RecorderBar phase={phase} setPhase={setPhase} newFlow={newFlow} />;
}

function RecorderBar({ phase, setPhase, newFlow }: { phase: Phase; setPhase: Dispatch<SetStateAction<Phase>>; newFlow: (f: Flow) => void }) {
  const frames = useDoc((s) => s.frames);
  const flows = useDoc((s) => s.flows);
  const view = useViewApi();
  const [name, setName] = useState("");
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const recording = phase.at === "recording";

  // One bridge per live frame, only while recording.
  const live = frames
    .filter((f) => !f.draft && f.src)
    .map((f) => `${f.id}\u0000${f.src}`)
    .join("\u0001");
  useEffect(() => {
    if (!recording) return;
    const bridges: Bridge[] = [];
    for (const f of framesRef.current) {
      if (f.draft || !f.src) continue;
      const origin = frameOrigin(f.src, location.href);
      if (!origin) continue;
      const b = createBridge(window, () => iframeOf(f.id)?.contentWindow, origin);
      b.onMessage((m) => {
        if (m.type !== "inspa:route" && m.type !== "inspa:ready") return;
        setPhase((p) =>
          p.at === "recording" ? { at: "recording", steps: recordNavigation(p.steps, framesRef.current, f.id, m.url, m.type === "inspa:ready") } : p,
        );
      });
      bridges.push(b);
    }
    return () => bridges.forEach((b) => b.close());
  }, [recording, live, setPhase]);

  const start = () => {
    const selected = view.getState().selected;
    const first = frames.find((f) => f.id === selected && !f.draft && !f.stateOf);
    setPhase({ at: "recording", steps: first ? [first.id] : [] });
  };
  const stop = () => setPhase((p) => (p.at === "recording" && p.steps.length >= 2 ? { at: "naming", steps: p.steps } : { at: "idle" }));
  const save = (steps: string[]) => {
    const f = makeFlow(recordedFlowId(name.trim() || "New flow", flows), name, steps);
    newFlow(f);
    setName("");
    setPhase({ at: "idle" });
    if (view.getState().flow !== f.id) view.getState().pickFlow(f.id);
  };
  const onNameKey = (e: KeyboardEvent<HTMLInputElement>, steps: string[]) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save(steps);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setName("");
      setPhase({ at: "idle" });
    }
    // The canvas's own keys (N for a note, V for Select) leave the name field alone.
    e.stopPropagation();
  };
  const what = (n: number) => `${n} ${n === 1 ? "screen" : "screens"}`;

  return (
    <div className="v-banner v-banner--quiet ed-record" role="status" data-testid="flow-record" data-phase={phase.at}>
      {phase.at === "idle" ? (
        <>
          <span>Walk the app to make a flow</span>
          <button type="button" onClick={start} data-testid="flow-record-start">
            Record a flow
          </button>
        </>
      ) : phase.at === "recording" ? (
        <>
          <span className="ed-record-dot" aria-hidden="true" />
          <span data-testid="flow-record-count">Recording · {what(phase.steps.length)}</span>
          <button type="button" onClick={stop} data-testid="flow-record-stop">
            Stop
          </button>
        </>
      ) : (
        <>
          <span>{what(phase.steps.length)}</span>
          <input
            className="ed-flows-name"
            type="text"
            autoFocus
            value={name}
            placeholder="Name this flow"
            aria-label="Flow name"
            data-testid="flow-record-name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => onNameKey(e, phase.steps)}
          />
        </>
      )}
    </div>
  );
}

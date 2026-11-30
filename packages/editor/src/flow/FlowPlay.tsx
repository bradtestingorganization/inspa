/**
 * Play a flow (master doc › E05 Flow, FR-14 › Play): walks the picked flow full-window in Interact mode, like a
 * prototype. Each step is its screen, live and usable (the app at the screen's route); → and ← step, held at the
 * ends (playStep), and Escape or Close goes back to the canvas with the flow still picked.
 *
 * The keys are taken in the capture phase while it plays, so the canvas's own arrow and letter keys never fire under it.
 */
import { useEffect, useRef } from "react";
import { useDoc, useView, useViewApi } from "../stores.js";
import { playStep } from "./flows.js";

export function FlowPlay() {
  const view = useViewApi();
  const playing = useView((s) => s.playing);
  const flows = useDoc((s) => s.flows);
  const frames = useDoc((s) => s.frames);
  const close = useRef<HTMLButtonElement>(null);
  const flow = playing ? flows.find((f) => f.id === playing.flow) : undefined;

  useEffect(() => {
    if (!flow) return;
    const onKey = (e: KeyboardEvent) => {
      const at = view.getState().playing?.at ?? 0;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") view.getState().play({ flow: flow.id, at: playStep(flow, at, e.key) });
      else if (e.key === "Escape") view.getState().play(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [flow, view]);

  // Focus lands in the player, so the keys and a screen reader start there.
  useEffect(() => {
    if (flow) close.current?.focus();
  }, [flow]);

  if (!playing || !flow || !flow.steps.length) return null;
  const at = Math.min(playing.at, flow.steps.length - 1);
  const frame = frames.find((f) => f.id === flow.steps[at]);
  const go = (key: "ArrowRight" | "ArrowLeft") => view.getState().play({ flow: flow.id, at: playStep(flow, at, key) });

  return (
    <div className="ed-play" role="dialog" aria-modal="true" aria-label={`Playing ${flow.name}`} data-testid="flow-play">
      <div className="ed-play-bar">
        <b className="ed-play-name">{flow.name}</b>
        <span className="ed-play-step" data-testid="flow-play-step" aria-live="polite">
          {at + 1} of {flow.steps.length} · {frame?.name ?? "Missing screen"}
        </span>
        <span className="ed-play-nav">
          <button type="button" className="v-tb" aria-label="Previous step" title="Previous step (←)" disabled={at === 0} onClick={() => go("ArrowLeft")}>
            ←
          </button>
          <button
            type="button"
            className="v-tb"
            aria-label="Next step"
            title="Next step (→)"
            disabled={at === flow.steps.length - 1}
            onClick={() => go("ArrowRight")}
          >
            →
          </button>
          <button
            ref={close}
            type="button"
            className="v-tb"
            title="Back to the canvas (Esc)"
            data-testid="flow-play-close"
            onClick={() => view.getState().play(null)}
          >
            Close
          </button>
        </span>
      </div>
      <div className="ed-play-stage">
        {frame?.src ? (
          <iframe key={frame.id} className="ed-play-frame" title={frame.name} src={frame.src} data-testid="flow-play-frame" />
        ) : (
          <div className="ed-play-empty">
            <b>{frame?.name ?? "Missing screen"}</b>
            <span>{frame ? "Not running yet: start the app to play this step." : "This screen is no longer on the canvas."}</span>
          </div>
        )}
      </div>
    </div>
  );
}

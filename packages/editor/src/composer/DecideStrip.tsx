/**
 * The decide strip (master doc › V3-08 Composer, "The capsule becomes the decide strip", RN-8, RN-13; MO-CM-12..15):
 * the composer's third shape. One card per option (letter, the agent's title for the take, on-system score, files,
 * findings) in a radiogroup "Pick an option"; one ring glides between them (snap). 1, 2, 3 and ← → (or hovering a card)
 * preview an option: the camera glides to its frame, the frame is selected and the other options dim to 55 %. ↵ or
 * Pick picks it (the run's `pick`); Esc keeps all of them as explore drafts. It enters on glide from the capsule's
 * bottom edge. The decide model is ./decide.ts.
 */
import { liquid } from "@inspa/kit/motion";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPanelCamera } from "../panels/flights.js";
import { frameBox } from "../panels/geometry.js";
import { fitBox } from "../camera.js";
import { INSPECTOR_WIDTH } from "../inspector/store.js";

/** E02 Geometry: 12 px clear of every island. */
const EDGE = 12;
import { useDocApi, useViewApi } from "../stores.js";
import { useSegThumb } from "../inspector/segThumb.js";
import { decideKey, decideStart, metricsText, pickOutcome } from "./decide.js";
import type { DecideOffer } from "./deciding.js";

export interface DecideStripProps {
  offer: DecideOffer;
  pick: ((runId: string, optionId: string) => void) | null;
  /** Esc / Keep all: the run's keep, which settles the run (#1732). */
  keep?: ((runId: string) => void) | null;
  /** The strip is done: picked (the toast's words) or kept all. */
  onDone: (outcome: { picked: boolean; text: string }) => void;
}

/** The box around several frame boxes (OP-3: an option shown on many screens). */
function unionBox(boxes: ReadonlyArray<ReturnType<typeof frameBox>>): ReturnType<typeof frameBox> {
  if (boxes.length === 1) return boxes[0]!;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    ...boxes[0]!,
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

export function DecideStrip({ offer, pick, keep, onDone }: DecideStripProps) {
  const view = useViewApi();
  const doc = useDocApi();
  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [state, setState] = useState(() => decideStart(offer.options));
  const [said, setSaid] = useState("");
  const previewed = offer.options.find((o) => o.id === state.previewed) ?? offer.options[0]!;
  useSegThumb(track, state.previewed, "decide-ring");
  // One camera for the strip's moves, so a pick's flight back to the original replaces a preview glide still under way
  // (two cameras would each read the other's writes as input and both stop).
  const camera = useMemo(() => createPanelCamera(view, () => ({ w: window.innerWidth, h: window.innerHeight })), [view]);

  // MO-CM-12: the capsule becomes the strip (glide, from its bottom edge); the cards fade up after the shape.
  useLayoutEffect(() => {
    if (root.current) void liquid.enter(root.current, { spring: "glide", origin: "50% 100%" });
  }, []);

  // MO-CM-13: preview: the camera glides to the option's frame, which is selected; the other options dim.
  useEffect(() => {
    const frames = doc.getState().frames;
    // OP-3: an open run's option shows on every screen it changed; the camera fits all of them.
    const mineIds = previewed.frameIds ?? [previewed.frameId];
    const mine = mineIds.map((id) => frames.find((x) => x.id === id)).filter((x): x is (typeof frames)[number] => !!x);
    const f = mine[0];
    if (f) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      view.getState().select(f.id);
      // Centred in the free canvas: right of the left island, left of the inspector the selection opens, above the strip.
      const rail = document.querySelector(".ed-rail")?.getBoundingClientRect();
      const insets = {
        left: (rail ? rail.right : 0) + EDGE,
        right: EDGE + INSPECTOR_WIDTH + EDGE,
        top: 64,
        bottom: Math.max(64, h - (root.current?.getBoundingClientRect().top ?? h - 64) + EDGE),
      };
      camera.fly(fitBox(unionBox(mine.map(frameBox)), w, h, insets, view.getState().camera.zoom));
    }
    const ids = offer.options.flatMap((o) => o.frameIds ?? [o.frameId]);
    for (const el of document.querySelectorAll<HTMLElement>("[data-frame]")) {
      if (!ids.includes(el.dataset.frame ?? "")) continue;
      if (mineIds.includes(el.dataset.frame ?? "")) delete el.dataset.dim;
      else el.dataset.dim = "";
    }
    setSaid(
      `Previewing ${previewed.letter}${previewed.headline ? `, ${previewed.headline}` : ""}${previewed.onSystem !== undefined ? `, ${Math.round(previewed.onSystem * 100)}% on-system` : ""}`,
    );
  }, [previewed, offer.options, view, doc, camera]);
  useEffect(
    () => () => {
      for (const el of document.querySelectorAll<HTMLElement>("[data-frame][data-dim]")) delete el.dataset.dim;
    },
    [],
  );

  const finish = (id: string | null) => {
    const out = pickOutcome(offer.options, id);
    if (id && pick) {
      // V3-08 MO-CM-14: the pick flows into the original frame's place and the others fold into its explore pile chip
      // (DX-8), so the camera goes back to the original with them (the preview had flown it to the option).
      const frames = doc.getState().frames;
      const chosen = frames.find((f) => f.id === offer.options.find((o) => o.id === id)?.frameId);
      const orig = chosen?.route
        ? frames.find((f) => f.route === chosen.route && !f.id.startsWith("option-") && !offer.options.some((o) => o.frameId === f.id))
        : undefined;
      if (orig) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const rail = document.querySelector(".ed-rail")?.getBoundingClientRect();
        const insets = { left: (rail ? rail.right : 0) + EDGE, right: EDGE + INSPECTOR_WIDTH + EDGE, top: 64, bottom: 64 + EDGE };
        camera.fly(fitBox(frameBox(orig), w, h, insets, view.getState().camera.zoom));
      }
      pick(offer.runId, id);
    } else if (!id) keep?.(offer.runId);
    onDone({ picked: !!id, text: out.toast });
  };
  const act = (key: string) => {
    const r = decideKey(state, offer.options, key);
    if (r.action === "preview") setState(r.state);
    else if (r.action === "pick") finish(state.previewed);
    else if (r.action === "keep") finish(null);
    return r.action !== null;
  };

  // The keys are the strip's while it shows (V3-08 Keys: 1 2 3 · ← → preview, ↵ pick, Esc keep all), unless a text
  // field has focus.
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!["1", "2", "3", "4", "5", "6", "7", "8", "9", "ArrowLeft", "ArrowRight", "Enter", "Escape"].includes(e.key)) return;
      // Enter on a focused button inside the strip is that button's.
      if (e.key === "Enter" && t?.closest('[data-testid="composer-decide"] button')) return;
      if (actRef.current(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div ref={root} className="ed-decide" data-testid="composer-decide-strip">
      <div ref={track} className="ed-decide-cards" role="radiogroup" aria-label="Pick an option" data-testid="composer-decide">
        <span className="ed-decide-ring" data-glide="decide-ring" aria-hidden="true" />
        {offer.options.map((o, i) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={o.id === state.previewed}
            aria-disabled={o.failed ? true : undefined}
            aria-label={`${o.letter}${o.headline ? `, ${o.headline}` : ""}${o.failed ? `, didn't finish: ${o.failed}` : metricsText(o) ? `, ${metricsText(o)}` : ""}`}
            className="ed-decide-card"
            data-letter={o.letter}
            data-testid="composer-decide-option"
            data-stagger=""
            tabIndex={o.id === state.previewed ? 0 : -1}
            onPointerEnter={() => !o.failed && setState({ previewed: o.id })}
            onClick={() => !o.failed && setState({ previewed: o.id })}
          >
            <b className="l">{o.letter}</b>
            <span className="t">{o.failed ? "Didn't finish" : (o.headline ?? `Option ${i + 1}`)}</span>
            <span className="m" data-testid="run-option-metrics">
              {o.failed ?? metricsText(o)}
            </span>
          </button>
        ))}
      </div>
      <div className="ed-decide-foot">
        <span className="v-chint" data-testid="composer-decide-hint">
          1 2 3 preview · ↵ pick · Esc keep all
        </span>
        <button type="button" className="ed-decide-keep" data-testid="composer-decide-keep" onClick={() => finish(null)}>
          Keep all
        </button>
        <button
          type="button"
          className="ed-decide-pick"
          data-testid="run-pick"
          aria-disabled={!pick || offer.busy ? true : undefined}
          onClick={() => pick && !offer.busy && finish(state.previewed)}
        >
          Pick {previewed.letter}
        </button>
      </div>
      <p className="ed-f-vh" role="status" aria-live="polite" data-testid="composer-decide-live">
        {said}
      </p>
    </div>
  );
}

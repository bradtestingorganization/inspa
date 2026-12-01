/**
 * The rainbow "being edited" ring: a 2 px screen-constant conic-gradient ring turning round whatever a run is editing
 * (an element's box, or a whole frame), from the run's start until it lands, then one quick green (landed) or red
 * (failed) pulse. Which things: editing.ts. The frame header's and the pill's spinners are `.ed-rainbow-dot`
 * (editing.css), the header's switched by editingFrames.ts. Placed like the hold layer: from the camera, outside React,
 * once per animation frame while anything shows. Only transform and opacity animate.
 */
import "./editing.css";
import { useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Frame } from "../doc.js";
import { iframeOf } from "../inspector/designModel.js";
import { useOverlayCommands } from "../overlay/commands.js";
import { OverlayContext, sameElement, type ElementRef } from "../overlay/selection.js";
import { useLocks } from "../overlay/useLockKeys.js";
import { useDoc, useViewApi } from "../stores.js";
import { editingSay, editingTargets, PULSE_MS, workingFrames, type EditTarget } from "./editing.js";
import { setEditingFrames } from "./editingFrames.js";
import type { RunsHost } from "./Runs.js";

/** A frame's own corner (FR-1). */
const FRAME_RADIUS = 4;

/** The element's border radius in the frame, in CSS px; a cross-origin or missing element gets a soft default. */
function radiusOf(el: ElementRef): number {
  try {
    const doc = iframeOf(el.frameId)?.contentDocument;
    const node = doc?.querySelectorAll(`[data-inspa-src="${CSS.escape(el.src)}"]`)[el.nth];
    if (node) return Math.min(parseFloat(doc!.defaultView!.getComputedStyle(node).borderTopLeftRadius) || 0, Math.min(el.box.width, el.box.height) / 2);
  } catch {
    /* cross-origin: fall through */
  }
  return 4;
}

export function RunsEditing({ host }: { host: RunsHost }) {
  const overlay = useContext(OverlayContext);
  const commands = useOverlayCommands();
  const locks = useLocks(commands);
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;
  const runs = useStore(host.store, (s) => s.runs);
  const layer = useRef<HTMLDivElement>(null);
  const radii = useRef(new Map<string, number>());
  const [selection, setSelection] = useState<readonly ElementRef[]>(() => overlay?.getState().selection ?? []);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!overlay) return;
    setSelection(overlay.getState().selection);
    return overlay.subscribe((s) => setSelection(s.selection));
  }, [overlay]);

  // The landed/failed pulse ends by itself: wake once, when the earliest one is due.
  useEffect(() => {
    const t = Date.now();
    const due = runs.flatMap((r) => (r.endedAt !== undefined && t - r.endedAt < PULSE_MS ? [r.endedAt + PULSE_MS - t + 20] : []));
    setNow(t);
    if (!due.length) return;
    const id = setTimeout(() => setNow(Date.now()), Math.min(...due));
    return () => clearTimeout(id);
  }, [runs]);

  const targets: EditTarget[] = editingTargets(runs, selection, frames, now, locks, commands.lockKeyOf);
  const working = workingFrames(targets);
  const workingKey = [...working].sort().join("|");
  useEffect(() => setEditingFrames(working), [workingKey]);
  useEffect(() => () => setEditingFrames(new Set()), []);

  useEffect(() => {
    const root = layer.current;
    if (!root || !targets.length) return;
    let raf = 0;
    const draw = () => {
      const { x, y, zoom } = view.getState().camera;
      const sel = overlay?.getState().selection ?? [];
      for (const node of root.querySelectorAll<HTMLElement>("[data-edit]")) {
        const t = targets.find((q) => q.key === node.dataset.edit);
        const f = t && framesRef.current.find((fr) => fr.id === t.frameId);
        node.hidden = !f;
        if (!t || !f) continue;
        let w = f.w;
        let h = f.h;
        let left = f.x;
        let top = f.y;
        let r = FRAME_RADIUS;
        if (t.el) {
          const box = (sel.find((s) => sameElement(s, t.el!)) ?? t.el).box;
          ({ width: w, height: h } = box);
          left += box.x;
          top += box.y;
          if (!radii.current.has(t.key)) radii.current.set(t.key, radiusOf(t.el));
          r = radii.current.get(t.key)!;
        }
        w *= zoom;
        h *= zoom;
        // 2 px of screen, drawn just outside the box so the ring never covers what is being edited.
        node.style.transform = `translate(${x + left * zoom - 2}px, ${y + top * zoom - 2}px)`;
        node.style.width = `${w + 4}px`;
        node.style.height = `${h + 4}px`;
        node.style.setProperty("--ed-r", `${r * zoom + 2}px`);
        node.style.setProperty("--ed-d", `${Math.hypot(w, h) + 8}px`);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  });

  const first = targets[0];
  const live =
    first &&
    (first.phase !== "working"
      ? editingSay(first)
      : targets.length > 1
        ? `${first.run.agent ?? "Claude"} is editing ${targets.length} things`
        : editingSay(first));
  return (
    <>
      <div className="ed-sr" aria-live="polite" role="status" data-testid="editing-live">
        {live}
      </div>
      {!!targets.length && (
        <div ref={layer} className="ed-editing" aria-hidden="true">
          {targets.map((t) => (
            <div
              key={t.key}
              className="ed-ring"
              data-testid="editing-ring"
              data-edit={t.key}
              data-phase={t.phase}
              data-kind={t.el ? "element" : "frame"}
              hidden
            >
              <span className="ed-ring-line">
                <i />
              </span>
              {t.phase !== "working" && (
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  {t.phase === "landed" ? <path d="M3.5 8.5l3 3 6-7" /> : <path d="M4 4l8 8M12 4l-8 8" />}
                </svg>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

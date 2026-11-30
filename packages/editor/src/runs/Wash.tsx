/**
 * RN-9 the landed wash (#610, master doc › Canvas screens › E11 Runs; DS-Canvas, the kit's `.k-landed`): when a run
 * lands, exactly what it changed washes blue and settles over 600 ms, once per landing. Reduced motion: the kit keeps
 * the wash still for as long as the box is drawn, so it shows for the same 600 ms and goes. A run that held its element
 * (RN-4, Hold.tsx) lands with the aura on its wash (`.k-agent.k-landed`): the kit fades the aura out over 320 ms while
 * the wash plays, the hold collapsing into it; under reduced motion the kit drops the aura and only the wash shows.
 *
 * A screen-space layer over the canvas, under the islands, like the overlay layer (#487): each box is placed from the
 * camera, the frame and the element's box, written outside React once per animation frame while a wash plays. The box
 * follows the element when the landing's hot update moves it (the overlay finds the selection again).
 */
import "@inspa/kit/canvas.css";
import "./landed.css";
import { useContext, useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { OverlayContext, sameElement, type ElementRef } from "../overlay/selection.js";
import { useDoc, useViewApi } from "../stores.js";
import type { RunsStore } from "./store.js";
import { wasHeld } from "./hold-geometry.js";
import { newlyLanded, WASH_MS, washTargets } from "./landed.js";

interface Wash {
  key: string;
  el: ElementRef;
  /** The run held this element until it landed (RN-4): the aura collapses into the wash. */
  held: boolean;
}

export function RunsWash({ store }: { store: RunsStore }) {
  const overlay = useContext(OverlayContext);
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;
  const layer = useRef<HTMLDivElement>(null);
  const [washes, setWashes] = useState<readonly Wash[]>([]);

  // One wash per landing, on the selected elements written where the run was sent.
  useEffect(() => {
    if (!overlay) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const unsub = store.subscribe((s, prev) => {
      if (s.runs === prev.runs) return;
      const selection = overlay.getState().selection;
      const add = newlyLanded(s.runs, prev.runs).flatMap((r) => {
        const held = wasHeld(r, prev.runs);
        return washTargets(r, selection).map((el) => ({
          key: `${r.id}:${r.endedAt ?? 0}:${el.src}#${el.nth}`,
          el,
          held,
        }));
      });
      if (!add.length) return;
      setWashes((w) => [...w, ...add]);
      const keys = new Set(add.map((a) => a.key));
      const t = setTimeout(() => {
        timers.delete(t);
        setWashes((w) => w.filter((x) => !keys.has(x.key)));
      }, WASH_MS);
      timers.add(t);
    });
    return () => {
      unsub();
      for (const t of timers) clearTimeout(t);
    };
  }, [store, overlay]);

  // Placing: from the camera every animation frame while a wash plays (it lasts 600 ms).
  useEffect(() => {
    const el = layer.current;
    if (!el || !washes.length) return;
    let raf = 0;
    const draw = () => {
      const { x, y, zoom } = view.getState().camera;
      const selection = overlay?.getState().selection ?? [];
      for (const node of el.querySelectorAll<HTMLElement>("[data-testid=runs-wash]")) {
        const w = washes.find((x) => x.key === node.dataset.key);
        if (!w) continue;
        // The element's box now: the landing's hot update may have moved it.
        const box = (selection.find((s) => sameElement(s, w.el)) ?? w.el).box;
        const f = framesRef.current.find((fr) => fr.id === w.el.frameId);
        node.hidden = !f;
        if (!f) continue;
        node.style.transform = `translate(${x + (f.x + box.x) * zoom}px, ${y + (f.y + box.y) * zoom}px)`;
        node.style.width = `${box.width * zoom}px`;
        node.style.height = `${box.height * zoom}px`;
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [washes, view, overlay]);

  if (!overlay) return null;
  return (
    <div ref={layer} className="ed-wash" aria-hidden="true">
      {washes.map((w) => (
        <div key={w.key} className={w.held ? "k-agent k-landed" : "k-landed"} data-testid="runs-wash" data-key={w.key} data-name={w.el.name} hidden />
      ))}
    </div>
  );
}

/**
 * OV-5 Measure (master doc › E06 Overlay; the math and rules in measure-geometry.ts): hold ⌥ with one element selected and pink
 * one-pixel lines (the kit's `.k-guide`) run to the hovered element or the parent's edges, each with its label (the
 * kit's `.k-measure`, "12 · space-3"). Releasing ⌥ clears it at once; Measure never moves anything. Not in Simple.
 *
 * The lines are worked out when the selection, the hover or ⌥ change (the host's `measure`, on the cached box tree),
 * and placed on the screen outside React, again on every camera move (docs/polish.md). With no host `measure`
 * slot, nothing is drawn.
 */
import "@inspa/kit/canvas.css";
import "@inspa/kit/overlay.css";
import "./measure.css";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useDoc, useView, useViewApi } from "../stores.js";
import { useOverlayCommands } from "./commands.js";
import type { BoxTree } from "./hit.js";
import { lineOnScreen, measureLabel, measurePair, measuring } from "./measure-geometry.js";
import { useOverlay } from "./selection.js";
import { useMeasureKeys } from "./useMeasureKeys.js";

const across = (side: string) => side === "left" || side === "right";

export function Measure({ treeOf }: { treeOf: (frameId: string) => BoxTree | undefined }) {
  const view = useViewApi();
  const commands = useOverlayCommands();
  const keys = useMeasureKeys();
  const simple = useView((s) => s.depth === "simple");
  const selection = useOverlay((s) => s.selection);
  const hover = useOverlay((s) => s.hover);
  const interact = useOverlay((s) => s.interact);
  const frames = useDoc((s) => s.frames);
  const measure = commands.measure;
  const on = !!measure && measuring({ alt: keys.alt && !keys.wheeled, simple, interact, selection });

  // While measuring, the frames stay shielded under ⌥ (measure.css), so the pointer keeps hovering their elements.
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    root.setAttribute("data-ed-measure", "");
    return () => root.removeAttribute("data-ed-measure");
  }, [on]);

  const sel = on ? selection[0] : undefined;
  const lines = useMemo(() => {
    if (!sel || !measure) return [];
    const pair = measurePair(treeOf(sel.frameId), sel, hover);
    return pair ? measure(pair.from, pair.to) : [];
  }, [sel, hover, measure, treeOf]);
  const frame = sel ? frames.find((f) => f.id === sel.frameId) : undefined;

  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || !frame || !lines.length) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const p = { camera: view.getState().camera, frame };
      lines.forEach((l, i) => {
        const s = lineOnScreen(l, p);
        const line = el.querySelector<HTMLElement>(`[data-testid=editor-measure-line][data-i="${i}"]`);
        const label = el.querySelector<HTMLElement>(`[data-testid=editor-measure-label][data-i="${i}"]`);
        if (line) {
          line.style.left = `${Math.min(s.x1, s.x2)}px`;
          line.style.top = `${Math.min(s.y1, s.y2)}px`;
          if (across(l.side)) line.style.width = `${Math.abs(s.x2 - s.x1)}px`;
          else line.style.height = `${Math.abs(s.y2 - s.y1)}px`;
        }
        if (label) {
          label.style.left = `${(s.x1 + s.x2) / 2}px`;
          label.style.top = `${(s.y1 + s.y2) / 2}px`;
        }
      });
    };
    draw();
    const off = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera && !raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [lines, frame, view]);

  if (!lines.length) return null;
  return (
    <div ref={layer} className="ed-measure" data-testid="editor-measure">
      {lines.map((l, i) => (
        <Fragment key={`${l.side}:${i}`}>
          <span
            className={`k-guide ${across(l.side) ? "k-guide--h" : "k-guide--v"}`}
            data-testid="editor-measure-line"
            data-i={i}
            data-side={l.side}
            data-px={l.px}
          />
          <span className="k-measure ed-measure-label" data-testid="editor-measure-label" data-i={i} data-across={across(l.side) ? "" : undefined}>
            {measureLabel(l)}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

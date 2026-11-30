/**
 * RN-4 the canvas hold (#610, master doc › Canvas screens › E11 Runs): the kit's agent aura (`.k-agent`) on everything
 * a run holds, and its chip (`.k-agentchip`) naming whose run, the agent, the file and the step. Clicking the chip
 * opens the run (RN-3's open). Teammates' runs look the same, with their initial on the chip. Locked elements are
 * never held. The pure reads are in hold-geometry.ts.
 *
 * A screen-space layer over the canvas, under the islands, like RN-9's wash: each box is placed from the camera, the
 * frame and the element's box, written outside React once per animation frame while anything is held. When the run
 * lands, the hold goes and RN-9's wash takes its place with the aura on it, which the kit fades out over 320 ms while
 * the blue wash plays (the collapse; reduced motion: the wash alone).
 */
import "@inspa/kit/canvas.css";
import "./hold.css";
import { useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Frame } from "../doc.js";
import { useOverlayCommands } from "../overlay/commands.js";
import { OverlayContext, sameElement, type ElementRef } from "../overlay/selection.js";
import { useLocks } from "../overlay/useLockKeys.js";
import { useDoc, useSession, useView, useViewApi } from "../stores.js";
import { holdChip, holds } from "./hold-geometry.js";
import type { RunsHost } from "./Runs.js";
import { SOLO } from "./store.js";

/** The chip sits this far under the box's bottom edge, at its left: the selection's name chip has the top edge. */
const CHIP_GAP = 4;

export function RunsHold({ host }: { host: RunsHost }) {
  const overlay = useContext(OverlayContext);
  const commands = useOverlayCommands();
  const locks = useLocks(commands);
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;
  const you = useSession((s) => s.you?.id ?? SOLO);
  const simple = useView((s) => s.depth === "simple");
  const runs = useStore(host.store, (s) => s.runs);
  const layer = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<readonly ElementRef[]>(() => overlay?.getState().selection ?? []);

  useEffect(() => {
    if (!overlay) return;
    setSelection(overlay.getState().selection);
    return overlay.subscribe((s) => setSelection(s.selection));
  }, [overlay]);

  const held = holds(runs, selection, locks, commands.lockKeyOf);

  // Placing: from the camera every animation frame while anything is held (the camera and the element can move).
  useEffect(() => {
    const root = layer.current;
    if (!root || !held.length) return;
    let raf = 0;
    const draw = () => {
      const { x, y, zoom } = view.getState().camera;
      const sel = overlay?.getState().selection ?? [];
      for (const node of root.querySelectorAll<HTMLElement>("[data-hold]")) {
        const h = held.find((q) => q.key === node.dataset.hold);
        const f = h && framesRef.current.find((fr) => fr.id === h.el.frameId);
        node.hidden = !f;
        if (!h || !f) continue;
        const box = (sel.find((s) => sameElement(s, h.el)) ?? h.el).box;
        const left = x + (f.x + box.x) * zoom;
        const top = y + (f.y + box.y) * zoom;
        if (node.dataset.testid === "runs-hold-chip") {
          node.style.transform = `translate(${left}px, ${top + box.height * zoom + CHIP_GAP}px)`;
          continue;
        }
        node.style.transform = `translate(${left}px, ${top}px)`;
        node.style.width = `${box.width * zoom}px`;
        node.style.height = `${box.height * zoom}px`;
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  });

  if (!overlay || !held.length) return null;
  const open = host.commands.open;
  return (
    <div ref={layer} className="ed-hold">
      {held.map((h) => (
        <div key={h.key} className="k-agent" data-testid="runs-hold" data-hold={h.key} data-run={h.run.id} data-name={h.el.name} hidden />
      ))}
      {held.map((h) => {
        const chip = holdChip(h.run, h.el, you, simple);
        const body = (
          <>
            {chip.avatar && (
              <span className="v-av ed-hold-av" aria-hidden="true">
                {chip.avatar}
              </span>
            )}
            <b>{chip.agent}</b>
            {chip.rest && <span className="ed-hold-rest">{chip.rest}</span>}
          </>
        );
        const label = `${chip.agent} · ${chip.rest}`;
        return open ? (
          <button
            key={h.key}
            type="button"
            className="k-agentchip"
            data-testid="runs-hold-chip"
            data-hold={h.key}
            data-run={h.run.id}
            aria-label={`Open the run: ${label}`}
            onClick={() => open(h.run.id)}
            hidden
          >
            {body}
          </button>
        ) : (
          <span key={h.key} className="k-agentchip" data-testid="runs-hold-chip" data-hold={h.key} data-run={h.run.id} title={label} hidden>
            {body}
          </span>
        );
      })}
    </div>
  );
}

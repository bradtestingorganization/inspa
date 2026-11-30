/**
 * RN-5 the approval card and RN-6 the question card, pinned next to what the run holds (#610, master doc › Canvas screens › E11 Runs: "Pinned
 * next to what the run holds, and listed under Needs you"). The same card as the tray's, placed 12 px right of the
 * element's box (left of it when the right side has no room), in screen space over the canvas like RN-9's wash.
 *
 * What a run holds is the element it was sent on (its `src`). The canvas knows that element's box only while it is in
 * the overlay's selection, so a held run whose element is no longer selected is pinned nowhere and stays under Needs
 * you in the tray rather than at a guessed place. When the engine's leases name what a run holds (#556), they replace
 * `src` here, as for the wash.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Frame } from "../doc.js";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { useDoc, useSession, useViewApi } from "../stores.js";
import { pinPlace } from "./approval.js";
import { washTargets } from "./landed.js";
import { ApprovalCard, QuestionCard, type RunsHost } from "./Runs.js";
import { SOLO } from "./store.js";

export function RunsPins({ host }: { host: RunsHost }) {
  const overlay = useContext(OverlayContext);
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;
  const you = useSession((s) => s.you?.id ?? SOLO);
  const runs = useStore(host.store, (s) => s.runs);
  const layer = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<readonly ElementRef[]>(() => overlay?.getState().selection ?? []);

  useEffect(() => {
    if (!overlay) return;
    setSelection(overlay.getState().selection);
    return overlay.subscribe((s) => setSelection(s.selection));
  }, [overlay]);

  const pins = runs.flatMap((r) => {
    // A question stands before anything is edited, so it is pinned first; an approval is pinned once the step is held.
    if (!r.question && r.needs?.kind !== "approval") return [];
    const el = washTargets(r, selection)[0];
    return el ? [{ run: r, el }] : [];
  });

  // Placing: from the camera every animation frame while a card is pinned (the camera and the element can move).
  useEffect(() => {
    const root = layer.current;
    if (!root || !pins.length) return;
    let raf = 0;
    const draw = () => {
      const { x, y, zoom } = view.getState().camera;
      // The pins sit under the islands, so the room on the right ends where the inspector starts when it is open.
      const insp = root.parentElement?.querySelector<HTMLElement>("[data-testid=editor-inspector]");
      const left = root.getBoundingClientRect().left;
      const inspLeft = insp && insp.offsetParent ? insp.getBoundingClientRect().left - left : Infinity;
      const size = {
        width: Math.min(root.clientWidth, inspLeft),
        height: root.clientHeight,
      };
      for (const node of root.querySelectorAll<HTMLElement>(".ed-pin")) {
        const p = pins.find((q) => q.run.id === node.dataset.run);
        const f = p && framesRef.current.find((fr) => fr.id === p.el.frameId);
        node.hidden = !f;
        if (!p || !f) continue;
        const box = {
          x: x + (f.x + p.el.box.x) * zoom,
          y: y + (f.y + p.el.box.y) * zoom,
          width: p.el.box.width * zoom,
        };
        const at = pinPlace(box, size);
        node.style.transform = `translate(${at.x}px, ${at.y}px)`;
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  });

  if (!overlay || !pins.length) return null;
  return (
    <div ref={layer} className="ed-pins">
      {pins.map(({ run }) => (
        <div key={run.id} className="ed-pin" data-testid={run.question ? "run-question-pin" : "run-approval-pin"} data-run={run.id} hidden>
          {run.question ? <QuestionCard run={run} commands={host.commands} /> : <ApprovalCard run={run} commands={host.commands} you={you} />}
        </div>
      ))}
    </div>
  );
}

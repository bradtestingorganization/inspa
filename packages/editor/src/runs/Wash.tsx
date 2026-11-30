/**
 * RN-9 the landed wash (#610, master doc › Canvas screens › E11 Runs): when a run lands, the editor tells the frame's
 * overlay (`inspa:landed`, packages/overlay features/landed.ts) and the overlay washes exactly what it changed, blue,
 * once per landing. The editor draws nothing itself; the overlay owns the box (and Reduced motion).
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useContext, useEffect, useRef } from "react";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { iframeOf } from "../inspector/designModel.js";
import { OverlayContext } from "../overlay/selection.js";
import { useDoc } from "../stores.js";
import type { RunsStore } from "./store.js";
import { newlyLanded, washTargets } from "./landed.js";

export function RunsWash({ store }: { store: RunsStore }) {
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;

  // One wash per landing, on the selected elements written where the run was sent.
  useEffect(() => {
    if (!overlay) return;
    return store.subscribe((s, prev) => {
      if (s.runs === prev.runs) return;
      const selection = overlay.getState().selection;
      for (const r of newlyLanded(s.runs, prev.runs)) {
        for (const el of washTargets(r, selection)) {
          const src = framesRef.current.find((f) => f.id === el.frameId)?.src;
          const origin = src ? frameOrigin(src, location.href) : null;
          if (!origin) continue;
          const b = createBridge(window, () => iframeOf(el.frameId)?.contentWindow, origin);
          b.post({ type: "inspa:landed", version: PROTOCOL_VERSION, src: el.src, kind: "landed" });
          b.close();
        }
      }
    });
  }, [store, overlay]);

  return null;
}

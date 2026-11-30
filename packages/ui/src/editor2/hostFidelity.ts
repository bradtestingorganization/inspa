/**
 * The fidelity dial, host side (#447, FR-18; master doc › E15): `setFidelity` keeps the level in the frame's facts and
 * tells the frame's overlay to draw it (`inspa:fidelity`, with @inspa/kit/fidelity.css as the message's text), and again
 * whenever that frame's page loads. `setCanvasFidelity` is the whole-canvas dial: every frame without a level of its own
 * is drawn at it. A view only: no file is written, and a reload of the editor is back at Real.
 */
import type { FrameCommands, FramesStore } from "@inspa/editor";
import fidelityCss from "@inspa/kit/fidelity.css?raw";
import { useEffect, useRef } from "react";
import { PROTOCOL_VERSION } from "../protocol.js";

type Level = NonNullable<ReturnType<FramesStore["getState"]>["frames"][string]["fidelity"]>;

export function postFidelity(root: ParentNode, id: string, level: Level): boolean {
  const win = root.querySelector<HTMLIFrameElement>(`[data-frame="${CSS.escape(id)}"] iframe`)?.contentWindow;
  if (!win) return false;
  try {
    win.postMessage({ type: "inspa:fidelity", version: PROTOCOL_VERSION, level, ...(level === "real" ? {} : { css: fidelityCss }) }, "*");
    return true;
  } catch {
    return false;
  }
}

/** The command, and the re-post when a frame's page (re)loads. */
export function useHostFidelity(store: FramesStore): Pick<FrameCommands, "setFidelity" | "setCanvasFidelity"> {
  const levels = useRef(new Map<string, Level>());
  const canvas = useRef<Level>("real");
  useEffect(() => {
    // The layout's own facts replace the store's frames after a move or a save: put the levels back.
    const off = store.subscribe((s) => {
      const lost = [...levels.current].filter(([id, l]) => s.frames[id] && s.frames[id]!.fidelity !== l);
      if (lost.length)
        s.mirror({
          frames: Object.fromEntries(Object.entries(s.frames).map(([id, f]) => [id, levels.current.has(id) ? { ...f, fidelity: levels.current.get(id)! } : f])),
        });
    });
    return off;
  }, [store]);
  useEffect(() => {
    const onLoad = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.tagName !== "IFRAME") return;
      const id = el.closest<HTMLElement>("[data-frame]")?.dataset.frame;
      const f = id ? store.getState().frames[id] : undefined;
      const level = f ? (f.fidelity ?? canvas.current) : undefined;
      if (id && level && level !== "real") postFidelity(document, id, level);
    };
    document.addEventListener("load", onLoad, true);
    return () => document.removeEventListener("load", onLoad, true);
  }, [store]);
  return {
    setFidelity: (id, level) => {
      levels.current.set(id, level);
      const f = store.getState().frames[id];
      if (f) store.getState().mirror({ frames: { ...store.getState().frames, [id]: { ...f, fidelity: level } } });
      postFidelity(document, id, level);
    },
    setCanvasFidelity: (level) => {
      canvas.current = level;
      for (const [id, f] of Object.entries(store.getState().frames)) if (!f.fidelity) postFidelity(document, id, level);
    },
  };
}

/** The overlay bridge to the selected live frame, for the panels that talk to its page (insert, token uses). */
import { useEffect, useState } from "react";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { useDoc, useView } from "../stores.js";
import type { Frame } from "../doc.js";

export function useFrameBridge(): { frame: Frame | null; bridge: Bridge | null } {
  const selected = useView((s) => s.selected);
  const frames = useDoc((s) => s.frames);
  const found = frames.find((f) => f.id === selected);
  const frame = found && !found.draft && found.src ? found : null;
  return { frame, bridge: useBridgeFor(frame) };
}

/** The frames a panel can talk to: live pages, not drafts. */
export const isLiveFrame = (f: Frame): boolean => !f.draft && !!f.src;

/** The overlay bridge to one given live frame. */
export function useBridgeFor(frame: Frame | null): Bridge | null {
  const id = frame?.id;
  const src = frame?.src;
  const [bridge, setBridge] = useState<Bridge | null>(null);
  useEffect(() => {
    if (!id || !src) return setBridge(null);
    const origin = frameOrigin(src, location.href);
    if (!origin) return setBridge(null);
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    setBridge(b);
    return () => {
      b.close();
      setBridge(null);
    };
  }, [id, src]);
  return bridge;
}

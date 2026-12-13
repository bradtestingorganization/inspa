/**
 * Instant token preview on every live frame (TK-2, #1534; research tokens-round-trip.md T5): before a token write,
 * the editor sets the custom property on each live frame's `:root` (the overlay's `inspa:token-preview`), so every
 * screen shows the new value at once; the write then lands in source and Hot reload takes over. `null` puts the
 * frame's own value back (after the write, on Revert, or when the write is refused).
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useCallback, useEffect, useRef } from "react";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { isLiveFrame } from "../panels/frameBridge.js";
import { useDoc } from "../stores.js";
import type { Frame } from "../doc.js";

/** Told of every token preview (a value, or `null` when it is cleared), so what is drawn in the editor follows too. */
export type TokenPreviewListener = (name: string, value: string | null) => void;
const previewListeners = new Set<TokenPreviewListener>();

/**
 * Follow token previews outside the live frames (DX-20, #1997): the drawn layers' host has no overlay, so it is told
 * here, in the same call that posts to the frames. Returns the unsubscribe.
 */
export function onTokenPreview(listener: TokenPreviewListener): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

/** Posts one preview to every live frame; returns how many frames it reached. */
export function previewOnFrames(frames: readonly Frame[], name: string, value: string | null, base = location.href): number {
  for (const listener of [...previewListeners]) listener(name, value);
  let reached = 0;
  for (const f of frames) {
    if (!isLiveFrame(f)) continue;
    const origin = frameOrigin(f.src!, base);
    if (!origin) continue;
    const b = createBridge(window, () => iframeOf(f.id)?.contentWindow, origin);
    if (b.post({ type: "inspa:token-preview", version: PROTOCOL_VERSION, name, value })) reached++;
    b.close();
  }
  return reached;
}

/**
 * `preview(name, value)` sets a token on every live frame; `preview(name, null)` clears it. Whatever is still
 * previewed when the component unmounts is cleared.
 */
export function useLiveTokenPreview(): (name: string, value: string | null) => void {
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const shown = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const name of shown.current) previewOnFrames(framesRef.current, name, null);
      shown.current.clear();
    },
    [],
  );
  return useCallback((name: string, value: string | null) => {
    if (value === null) shown.current.delete(name);
    else shown.current.add(name);
    previewOnFrames(framesRef.current, name, value);
  }, []);
}

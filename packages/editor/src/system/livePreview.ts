/**
 * Instant token preview on every live frame (TK-2, #1534; research tokens-round-trip.md T5): before a token write,
 * the editor sets the custom property on each live frame's `:root` (the overlay's `inspa:token-preview`), so every
 * screen shows the new value at once; the write then lands in source and Hot reload takes over. `null` puts the
 * frame's own value back (after the write, on Revert, or when the write is refused).
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useCallback, useEffect, useRef } from "react";
import { iframeOf } from "../layers/frameTree.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { isLiveFrame } from "../panels/frameBridge.js";
import { useDoc } from "../stores.js";
import type { Frame } from "../doc.js";

/** Posts one preview to every live frame; returns how many frames it reached. */
export function previewOnFrames(frames: readonly Frame[], name: string, value: string | null, base = location.href): number {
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
 * previewed when the component unmounts is cleared. A page that loads (or loads again) meanwhile is told what is shown.
 */
export function useLiveTokenPreview(): (name: string, value: string | null) => void {
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const shown = useRef(new Map<string, string>());
  useEffect(() => {
    const onReady = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type !== "inspa:ready" || !shown.current.size) return;
      const from = framesRef.current.filter((f) => iframeOf(f.id)?.contentWindow === e.source);
      for (const [name, value] of shown.current) previewOnFrames(from, name, value);
    };
    window.addEventListener("message", onReady);
    return () => {
      window.removeEventListener("message", onReady);
      for (const name of shown.current.keys()) previewOnFrames(framesRef.current, name, null);
      shown.current.clear();
    };
  }, []);
  return useCallback((name: string, value: string | null) => {
    if (value === null) shown.current.delete(name);
    else shown.current.set(name, value);
    previewOnFrames(framesRef.current, name, value);
  }, []);
}

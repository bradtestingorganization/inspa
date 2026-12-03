/**
 * One draft's host iframe (DR-7). `sandbox="allow-scripts"` without `allow-same-origin` gives the page an opaque origin
 * of its own, so the component code it draws can't reach the editor or the daemon (E16 › Security). The iframe's `src`
 * never changes, so it loads once; the scene reaches it as messages (`createDraftBridge`).
 */
import { useEffect, useRef } from "react";
import type * as Y from "yjs";
import { type DraftBridge, createDraftBridge } from "./bridge.js";

export const DRAFT_HOST_URL = "/draft-host.html";

export interface DraftHostFrameProps {
  doc: Y.Doc;
  /** Called once the bridge exists, and with null when it is gone: use it to `apply` ops and `select` layers. */
  onBridge(bridge: DraftBridge | null): void;
  onPick?(id: string | null, additive: boolean): void;
  src?: string;
  title?: string;
  className?: string;
}

export function DraftHostFrame({ doc, onBridge, onPick, src = DRAFT_HOST_URL, title = "Draft", className }: DraftHostFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const callbacks = useRef({ onBridge, onPick });
  callbacks.current = { onBridge, onPick };
  useEffect(() => {
    const bridge = createDraftBridge(doc, {
      post: (m) => frame.current?.contentWindow?.postMessage(m, "*"), // the host's origin is opaque
      onPick: (id, additive) => callbacks.current.onPick?.(id, additive),
    });
    const onMessage = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow) bridge.receive(e.data);
    };
    window.addEventListener("message", onMessage);
    callbacks.current.onBridge(bridge);
    return () => {
      window.removeEventListener("message", onMessage);
      bridge.dispose();
      callbacks.current.onBridge(null);
    };
  }, [doc]);
  return <iframe ref={frame} src={src} title={title} sandbox="allow-scripts" className={className} style={{ border: 0, width: "100%", height: "100%" }} />;
}

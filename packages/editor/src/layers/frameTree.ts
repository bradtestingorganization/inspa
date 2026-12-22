/**
 * Live frame iframe lookup and tree hook, extracted from the removed `LayersPanel.tsx` so the canvas,
 * inspector, overlay, library and connectors keep reaching live frame iframes.
 */
import { useEffect, useState } from "react";
import { PROTOCOL_VERSION, type LayerNode } from "@inspa/protocol";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";

/** How long the frame has to answer `inspa:get-tree` before giving up. */
export const TREE_TIMEOUT_MS = 4000;

export type TreeState = { status: "loading" } | { status: "error" } | { status: "ready"; nodes: LayerNode[]; truncated: boolean };

/** The frame element's iframe, matched on the dataset (no selector escaping). */
export function iframeOf(id: string): HTMLIFrameElement | null {
  for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
  return null;
}

/** The live tree of frame `id` at `src`: asked on mount, on Try again, and again whenever the frame loads. */
export function useFrameTree(id: string | null, src: string | null, attempt: number): { tree: TreeState; bridge: Bridge | null } {
  const [tree, setTree] = useState<TreeState>({ status: "loading" });
  const [bridge, setBridge] = useState<Bridge | null>(null);
  useEffect(() => {
    if (!id || !src) return;
    const origin = frameOrigin(src, location.href);
    if (!origin) {
      setTree({ status: "error" });
      return;
    }
    setTree({ status: "loading" });
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    setBridge(b);
    let answered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      b.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION });
      if (!answered && !timer) timer = setTimeout(() => !answered && setTree({ status: "error" }), TREE_TIMEOUT_MS);
    };
    b.onMessage((m) => {
      if (m.type === "inspa:tree") {
        answered = true;
        if (timer) clearTimeout(timer);
        setTree({ status: "ready", nodes: m.nodes, truncated: !!m.truncated });
      } else if (m.type === "inspa:ready") ask();
    });
    const onLoad = (e: Event) => {
      if (e.target instanceof HTMLIFrameElement && e.target === iframeOf(id)) ask();
    };
    document.addEventListener("load", onLoad, true);
    ask();
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("load", onLoad, true);
      b.close();
      setBridge(null);
    };
  }, [id, src, attempt]);
  return { tree, bridge };
}

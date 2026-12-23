/** The elements showing on a live page, asked of its overlay again whenever it says ready, changes, or `ms` passes. */
import { PROTOCOL_VERSION, type LayerNode, type MarkBox } from "@inspa/protocol";
import { useEffect, useState } from "react";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";

export interface PageBoxes {
  boxes: readonly MarkBox[];
  tree: readonly LayerNode[];
}
const NONE: PageBoxes = { boxes: [], tree: [] };

/** `win` finds the page's window each time (its frame may not be live yet); no `src`, nothing is asked. */
export function usePageBoxes(
  src: string | null,
  win: () => Window | null | undefined,
  key: string,
  ms: number,
  onMessage?: (b: Bridge, type: string, m: unknown) => void,
): PageBoxes {
  const [page, setPage] = useState<PageBoxes>(NONE);
  useEffect(() => {
    setPage(NONE);
    const origin = src && frameOrigin(src, location.href);
    if (!origin) return;
    const bridge = createBridge(window, win, origin);
    let live = true;
    let asking = false;
    let last = "";
    const ask = async () => {
      if (asking || document.hidden || !win()) return;
      asking = true;
      bridge.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION });
      const m = await bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes", 1500);
      asking = false;
      // No answer (a page not live, still loading): what was found stays.
      const now = m && JSON.stringify(m.boxes);
      if (!live || !m || now === last) return;
      last = now!;
      setPage((p) => ({ ...p, boxes: m.boxes }));
    };
    bridge.onMessage((m) => {
      if (m.type === "inspa:tree") setPage((p) => ({ ...p, tree: m.nodes }));
      else if (m.type === "inspa:ready") void ask();
      onMessage?.(bridge, m.type, m);
    });
    void ask();
    const t = setInterval(() => void ask(), ms);
    return () => {
      live = false;
      clearInterval(t);
      bridge.close();
    };
    // `win` and `onMessage` are read through `key`, which names the page.
  }, [src, key, ms]);
  return page;
}

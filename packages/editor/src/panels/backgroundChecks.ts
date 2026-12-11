/**
 * The Checks badge without opening the panel (master doc › E08 PN-1): each live screen is read once for its
 * off-token values and contrast, in its own frame (`inspa:get-audit`, then off again), and again every 20 s and
 * whenever the screens change. A screen with no live frame (a snapshot at far zoom) is read hidden once (screenReader.ts,
 * #1225), so the badge is known on the first open. The screen the open Checks panel keeps reading is skipped here: its own bridge is on.
 */
import { PROTOCOL_VERSION, type AuditMessage } from "@inspa/protocol";
import { useEffect } from "react";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { useCommands, useDoc, useView } from "../stores.js";
import "./commands.js";
import { railCounts } from "./counts.js";
import { readHidden } from "./screenReader.js";
import type { PanelId } from "./store.js";

const EVERY_MS = 20_000;
const ASK_MS = 3_000;

async function readFrame(f: Frame): Promise<unknown[] | null> {
  const origin = f.src ? frameOrigin(f.src, location.href) : null;
  if (!origin) return null;
  // A frame far out is a snapshot with no page to ask: read its page hidden (#1225).
  if (!iframeOf(f.id)) return readHidden(f);
  const bridge = createBridge(window, () => iframeOf(f.id)?.contentWindow, origin);
  try {
    const m = await new Promise<AuditMessage | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ASK_MS);
      const off = bridge.onMessage((msg) => {
        if (msg.type !== "inspa:audit") return;
        clearTimeout(timer);
        off();
        resolve(msg);
      });
      bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    });
    bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
    return m ? m.elements : null;
  } finally {
    bridge.close();
  }
}

export function useBackgroundChecks(open: PanelId | null): void {
  const auditPage = useCommands().panels?.auditPage;
  const frames = useDoc((s) => s.frames);
  const selected = useView((s) => s.selected);
  const skip = open === "checks" ? selected : null;
  useEffect(() => {
    if (!auditPage) return;
    let live = true;
    let busy = false;
    const sweep = async () => {
      if (busy) return;
      busy = true;
      try {
        for (const f of frames) {
          if (!live) return;
          if (f.draft || !f.src || f.id === skip) continue;
          // A snapshot screen is loaded hidden only until it has been read once: reloading every far screen's app every
          // sweep would run the user's pages nonstop behind the canvas. A Fix still clears its findings (clearChecks), and
          // it is read again when it runs live (zoomed in or selected).
          if (!iframeOf(f.id) && railCounts.getState().checksBy[f.id]) continue;
          const els = await readFrame(f);
          if (!els || !live) continue;
          const rows = await auditPage(els).catch(() => null);
          if (rows && live)
            railCounts.getState().setChecks(
              f.id,
              rows.map((r) => r.id),
            );
        }
      } finally {
        busy = false;
      }
    };
    railCounts.getState().dropChecks(Object.keys(railCounts.getState().checksBy).filter((id) => !frames.some((f) => f.id === id)));
    const first = setTimeout(() => void sweep(), 1500);
    const timer = setInterval(() => void sweep(), EVERY_MS);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [auditPage, frames, skip]);
}

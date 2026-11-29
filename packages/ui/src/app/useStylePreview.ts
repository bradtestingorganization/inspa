import { type MutableRefObject, useEffect } from "react";
import { changeKey, type PendingGroup } from "../design.js";
import { PROTOCOL_VERSION, type Selection, type StyleChange, type UiToOverlayMessage } from "../protocol.js";

/**
 * Live preview of the inspector's changes: one inspa:style-preview per element whose set changed,
 * and an empty one for an element that has none left. Moved out of App.tsx (#558) with no
 * behaviour change; call it where the effect sat, so it keeps its order.
 */
export function useStylePreview({
  pendingDesign,
  inspectorOwned,
  broadcast,
  selection,
  previewSent,
}: {
  pendingDesign: PendingGroup[];
  /** The `key|change` pairs the inspector set (the rest of a group's changes are not previewed). */
  inspectorOwned: string[];
  broadcast: (msg: UiToOverlayMessage) => void;
  selection: Selection | null;
  /** What each element's inspector preview in the overlay currently is (JSON of its changes), by `src`. */
  previewSent: MutableRefObject<Map<string, string>>;
}) {
  useEffect(() => {
    const wanted = new Map<string, { g: PendingGroup; changes: StyleChange[] }>();
    for (const g of pendingDesign) {
      const changes = g.changes.filter((c) => inspectorOwned.includes(`${g.key}|${changeKey(c)}`));
      if (changes.length) wanted.set(g.src, { g, changes });
    }
    const sent = previewSent.current;
    for (const [src, { g, changes }] of wanted) {
      const json = JSON.stringify(changes);
      if (sent.get(src) === json) continue;
      sent.set(src, json);
      broadcast({
        type: "inspa:style-preview",
        version: PROTOCOL_VERSION,
        src,
        ...(g.usage ? { usage: g.usage } : {}),
        component: g.component,
        tag: g.tag,
        changes,
      });
    }
    for (const src of [...sent.keys()]) {
      if (wanted.has(src)) continue;
      sent.delete(src);
      const g = selection && selection.src === src ? selection : null;
      broadcast({
        type: "inspa:style-preview",
        version: PROTOCOL_VERSION,
        src,
        component: g?.component ?? "",
        tag: g?.tag ?? "",
        changes: [],
      });
    }
    // previewSent is a ref: the same object on every render, so it is not a dependency.
  }, [pendingDesign, inspectorOwned, broadcast, selection]);
}

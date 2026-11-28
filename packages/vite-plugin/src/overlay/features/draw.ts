/**
 * Draw on the page (#734): the UI draws marks over the frame itself and asks `inspa:get-boxes`;
 * the overlay answers `inspa:boxes` with every visible stamped element's rect (../boxes.ts).
 */
import { collectMarkBoxes } from "../boxes.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

export function installDraw({ win, doc, post }: OverlayContext): OverlayFeature {
  return {
    onMessage: {
      "inspa:get-boxes": (data, e) => {
        // Draw on the page (#734): source locations and rects, to a real origin only (like inspect answers).
        if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
        const { boxes, truncated } = collectMarkBoxes(doc);
        post(
          {
            type: "inspa:boxes",
            version: PROTOCOL_VERSION,
            requestId: String(data.requestId ?? ""),
            scrollX: win.scrollX || 0,
            scrollY: win.scrollY || 0,
            width: win.innerWidth || 0,
            height: win.innerHeight || 0,
            boxes,
            ...(truncated ? { truncated: true } : {}),
          },
          e.origin,
        );
      },
    },
  };
}

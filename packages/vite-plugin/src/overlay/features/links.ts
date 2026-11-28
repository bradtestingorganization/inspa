/**
 * Page links (#1374): `inspa:get-links` asks which pages this page links to; the overlay answers
 * `inspa:links` (../links.ts) to the asking origin, so the canvas can draw arrows between screens.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { collectPageLinks } from "../links.js";
import { PROTOCOL_VERSION } from "../protocol.js";

export function installLinks({ win, doc, post }: OverlayContext): OverlayFeature {
  return {
    onMessage: {
      "inspa:get-links": (_data, e) => {
        // The pages this one links to (#1374): page content, so to a real origin only.
        if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
        post({ type: "inspa:links", version: PROTOCOL_VERSION, url: String(win.location?.href ?? ""), ...collectPageLinks(doc) }, e.origin);
      },
    },
  };
}

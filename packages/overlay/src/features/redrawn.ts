/**
 * Tells the editor when the page shows changed code (`inspa:redrawn`), so that it stops saying that a change is on its
 * way. The dev server's update comes first: Server Components are fetched after it, and drawn some time later.
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { SERVER_UPDATE_EVENT } from "../runtime-source/versions.js";
import { HOT_UPDATE_EVENT } from "../style-sync.js";

/** An update that changed nothing in the page's document is said to be in after this. */
export const NOTHING_NEW_MS = 1500;

export function installRedrawn({ win, doc, post }: OverlayContext): OverlayFeature {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    stop();
    post({ type: "inspa:redrawn", version: PROTOCOL_VERSION });
  };
  // The overlay's own marks on the page's elements are not the page's doing.
  const drawn = new MutationObserver((all) => all.some((m) => !m.attributeName?.startsWith("data-inspa")) && done());
  const stop = () => {
    drawn.disconnect();
    clearTimeout(timer);
  };
  const updated = () => {
    stop();
    drawn.observe(doc, { subtree: true, childList: true, characterData: true, attributes: true });
    timer = setTimeout(done, NOTHING_NEW_MS);
  };
  const events = [HOT_UPDATE_EVENT, SERVER_UPDATE_EVENT];
  for (const e of events) win.addEventListener(e, updated);
  return {
    dispose() {
      stop();
      for (const e of events) win.removeEventListener(e, updated);
    },
  };
}

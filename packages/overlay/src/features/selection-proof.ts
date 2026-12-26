/**
 * Keep the shared selection true of the text the page shows (#1586).
 *
 * The server holds the designer's selection (what a coding agent's `get_selection` reads) to the
 * text of each file the page drew it from, and stops answering it once the file has another text.
 * When the page itself moves on to that text (a hot update it applied: an agent's edit, a save), the
 * selection is still the designer's, and the page is the one that can say so: it posts
 * `inspa:selection-proof`, the selected elements' locations with the text each file's stamps are
 * now true of (`rev`) and, where the page can make them, their tokens. The UI shares that with the
 * server, which re-binds the selection only to a text the page has shown. A hot update that failed
 * changes nothing here, so the selection stays refused.
 *
 * Posted only when the proof of the same locations changed (a new selection, or one that moved, is the
 * overlay's own `inspa:select`), and never while the page cannot prove a location it needs a token
 * for (the runtime lookup still asking the proxy after a hot update).
 * Looked at on each overlay frame, at each Vite hot update, when the runtime lookup's versions
 * change, and once a second while something is selected (a hot update that changed nothing on screen).
 */
import { SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { locationProof } from "../element.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION, type SelectionProofItem } from "../protocol.js";
import { installPluginRevHook } from "../runtime-source/plugin-revs.js";
import { sourceVersionsOf } from "../runtime-source/versions.js";
import { HOT_UPDATE_EVENT } from "../style-sync.js";

/** How often the selection's proof is looked at with nothing else to prompt it. */
export const PROOF_CHECK_MS = 1000;

/** The proof of one element (`proven`: it has every token it needs), or null when it is not on the page. */
function proofOf(el: Element, needTokens: boolean): { item: SelectionProofItem; proven: boolean } | null {
  if (!el.isConnected || !el.hasAttribute(SRC_ATTRIBUTE)) return null;
  const { src, usage, rev, tokens } = locationProof(el);
  if (!src) return null;
  const proven = !needTokens || (!!tokens[src] && (!usage || !!tokens[usage]));
  return { item: { src, ...(usage ? { usage } : {}), ...(rev ? { rev } : {}), ...(Object.keys(tokens).length ? { tokens } : {}) }, proven };
}

export function installSelectionProof(ctx: OverlayContext): OverlayFeature {
  const { win } = ctx;
  /** A page served by the local proxy (the runtime lookup) proves locations with tokens only. */
  const meta = (win as unknown as { __INSPA__?: { sourceRev?: unknown } }).__INSPA__;
  const runtime = typeof meta === "object" && meta !== null && typeof meta.sourceRev === "string" && !!meta.sourceRev;
  /**
   * The proof the UI last heard for the current selection, by its locations: what the overlay's `inspa:select` said, or
   * this feature's last post. By location, because a hot update can take the usage away for a moment and give it back.
   */
  const heard = new Map<string, string>();
  let lastSelected: Element | null = null;

  function check(): void {
    const selected = ctx.selected;
    if (selected !== lastSelected) {
      lastSelected = selected;
      heard.clear();
    }
    if (!selected) return;
    const found = [selected, ...ctx.extras].map((el) => proofOf(el, runtime));
    if (found.some((one) => !one)) return; // in the middle of a hot update: the overlay re-finds it first
    const [element, ...extras] = found.map((one) => one!.item) as [SelectionProofItem, ...SelectionProofItem[]];
    const where = JSON.stringify(found.map((one) => [one!.item.src, one!.item.usage ?? ""]));
    // Not provable now (the runtime lookup still asking): nothing to say yet, and the next complete proof is news.
    const proof = found.every((one) => one!.proven) ? JSON.stringify([element, extras]) : "unproven";
    // A new selection, or one whose locations moved, is posted by the overlay itself (`inspa:select`,
    // also after a hot update: `restored`): its proof is what the UI has. Only a new proof of the same
    // locations (the page now runs another text of their files) is this feature's to post.
    const before = heard.get(where);
    heard.set(where, proof);
    if (before === undefined || before === proof || proof === "unproven") return;
    ctx.post({ type: "inspa:selection-proof", version: PROTOCOL_VERSION, element, extras });
  }

  const safeCheck = (): void => {
    try {
      check();
    } catch {
      // a page in the middle of an update: the next look will do
    }
  };
  // A page of the build plugin: note which text each element's stamps were rendered from when a module runs again (#1754).
  const removeHook = runtime ? undefined : installPluginRevHook(win);
  win.addEventListener(HOT_UPDATE_EVENT, safeCheck);
  const stopVersions = runtime ? sourceVersionsOf(win).onUpdate(safeCheck) : undefined;
  const timer = typeof win.setInterval === "function" ? win.setInterval(() => ctx.selected && safeCheck(), PROOF_CHECK_MS) : undefined;

  return {
    render: safeCheck,
    dispose() {
      win.removeEventListener(HOT_UPDATE_EVENT, safeCheck);
      removeHook?.();
      stopVersions?.();
      if (timer !== undefined) win.clearInterval(timer);
    },
  };
}

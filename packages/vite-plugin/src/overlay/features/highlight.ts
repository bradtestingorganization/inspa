/**
 * Full-screen variants (#187): `inspa:highlight` outlines the element the designer selected in
 * the main app, without selecting it. The element is re-found by the hot-reload rules
 * (../selection-key.ts) whenever it re-renders or appears late.
 *
 * client.ts puts `box` and `label` in the layer with its own outlines, calls `refresh` at the start
 * of every overlay frame and `render` after the selection's outline.
 */
import { OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import type { HighlightMessage } from "../protocol.js";
import { type SelectionKey, findBySrc, refindSelection, sameStamp } from "../selection-key.js";

export type Highlight = ReturnType<typeof installHighlight>;

export function installHighlight(ctx: OverlayContext) {
  const { doc, schedule, makeBox, makeLabel, place } = ctx;
  // The designer's selection from the main app, outlined inside a variant (#187).
  const highlightBox = makeBox("solid");
  highlightBox.setAttribute(OVERLAY_ATTRIBUTE, "highlight");
  highlightBox.style.background = "none";
  const highlightLabel = makeLabel();
  let highlightKey: SelectionKey | null = null;
  let highlighted: Element | null = null;

  /** Keep `highlighted` pointing at the element for `highlightKey` (it may re-render or appear late). */
  function refreshHighlight() {
    if (!highlightKey) {
      highlighted = null;
      return;
    }
    if (highlighted && highlighted.isConnected && sameStamp(highlighted, highlightKey.src, highlightKey.usage)) return;
    highlighted = refindSelection(doc, highlightKey)?.el ?? null;
    // A bare location (no usage, component or tag), e.g. a slot item's call site from the Design
    // tab's Slots: the element stamped there, by its call site first (`data-inspa-usage`), as
    // `inspa:select-src` finds it.
    if (!highlighted && !highlightKey.usage && !highlightKey.component && !highlightKey.tag) highlighted = findBySrc(doc, highlightKey.src);
  }

  function setHighlight(msg: HighlightMessage) {
    highlighted = null;
    highlightKey =
      typeof msg.src === "string" && msg.src
        ? {
            src: msg.src,
            ...(typeof msg.usage === "string" && msg.usage ? { usage: msg.usage } : {}),
            component: typeof msg.component === "string" ? msg.component : "",
            tag: typeof msg.tag === "string" ? msg.tag.toLowerCase() : "",
            index: 0,
          }
        : null;
    // Without component/tag only the exact stamp can match (the moved-line fallback needs both).
    schedule();
  }

  const onMessage: MessageHandlers = {
    "inspa:highlight": (data) => setHighlight(data),
  };

  return {
    onMessage,
    box: highlightBox,
    label: highlightLabel,
    refresh: refreshHighlight,
    render() {
      const selected = ctx.selected;
      place(highlightBox, highlightLabel, highlighted && highlighted !== selected ? highlighted : null);
    },
    /** True while there is an element to outline (found on the page or not). */
    get active(): boolean {
      return !!highlightKey;
    },
    /** The outlined element as of the last `refresh`, or null. */
    get element(): Element | null {
      return highlighted;
    },
  };
}

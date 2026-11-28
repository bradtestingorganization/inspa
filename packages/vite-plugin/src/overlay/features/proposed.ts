/**
 * Component proposals (Ink's Scratch rule): `inspa:proposed-markers` lists the elements a
 * proposal was made from (`src`, the element's `data-inspa-src` or, for a component instance,
 * its `data-inspa-usage`; `file:line` matches any column). The overlay keeps a dashed outline in
 * the component colour on each, tagged "proposed <Name>", through scroll, resize and hot reloads:
 * the screen hasn't changed, it only shows where the proposal would go. `proposals: []` removes them.
 */
import { COMPONENT_ACCENT, MAX_NOTE_MARKERS, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import type { ProposedMarker } from "../protocol.js";

/** How often a proposal whose element isn't on the page yet is looked for again. */
const RETRY_MS = 500;

/** The element stamped with `src` (as its source or its call site); `file:line` matches any column. */
export function findProposedElement(doc: Document, src: string): Element | null {
  const bare = !/:\d+:\d+$/.test(src);
  const hit = (v: string | null) => v !== null && (v === src || (bare && v.startsWith(`${src}:`)));
  for (const el of doc.querySelectorAll(`[${SRC_ATTRIBUTE}], [${USAGE_ATTRIBUTE}]`)) {
    if (el.closest(`[${OVERLAY_ATTRIBUTE}]`)) continue;
    if (hit(el.getAttribute(USAGE_ATTRIBUTE)) || hit(el.getAttribute(SRC_ATTRIBUTE))) return el;
  }
  return null;
}

export function installProposed({ doc, layer, schedule }: OverlayContext): OverlayFeature {
  let markers: ProposedMarker[] = [];
  let els: Array<Element | null> = [];
  let lastLook = 0;
  const boxes: HTMLDivElement[] = [];

  const look = () => {
    lastLook = Date.now();
    els = markers.map((m) => findProposedElement(doc, m.src));
  };

  return {
    onMessage: {
      "inspa:proposed-markers": (data) => {
        markers = (Array.isArray(data.proposals) ? data.proposals : [])
          .filter((m): m is ProposedMarker => !!m && typeof m.src === "string" && !!m.src && typeof m.name === "string" && !!m.name)
          .slice(0, MAX_NOTE_MARKERS)
          .map((m) => ({ src: m.src, name: m.name.slice(0, 80) }));
        look();
        schedule();
      },
    },
    render() {
      // Gone (a hot reload) or not there yet: look again, at most every RETRY_MS.
      if (els.some((e, i) => markers[i] && (!e || !e.isConnected)) && Date.now() - lastLook > RETRY_MS) look();
      while (boxes.length < markers.length) {
        const b = doc.createElement("div");
        b.setAttribute(OVERLAY_ATTRIBUTE, "proposed-marker");
        const tag = doc.createElement("span");
        tag.style.cssText = `position:absolute;left:-1px;top:-20px;height:18px;padding:0 6px;border-radius:4px;background:#fff;color:${COMPONENT_ACCENT};font:500 10px/18px ui-sans-serif,system-ui,sans-serif;box-shadow:0 1px 2px rgba(0,0,0,.15);white-space:nowrap;`;
        b.append(tag);
        layer.append(b);
        boxes.push(b);
      }
      boxes.forEach((box, i) => {
        const m = markers[i];
        const el = els[i];
        const r = m && el && el.isConnected ? el.getBoundingClientRect() : null;
        if (!m || !r) {
          box.style.display = "none";
          box.removeAttribute("data-proposed");
          return;
        }
        box.setAttribute("data-proposed", m.name);
        box.firstChild!.textContent = `proposed ${m.name}`;
        box.style.cssText = `position:absolute;display:block;pointer-events:none;box-sizing:border-box;border:1.5px dashed ${COMPONENT_ACCENT};border-radius:3px;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;height:${r.height + 4}px;`;
      });
    },
  };
}

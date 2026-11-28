/**
 * The agent working (#63, the master doc's canvas and agent kit, DS-Canvas "Agent working"): while a run holds an
 * element, the spark comet (`.k-agent`, @inspa/kit/canvas.css: a conic gradient of spark colours, a lap every 1.6 s,
 * linear) orbits it, and the agent chip (`.k-agentchip`) under it names the agent and the file it is editing. Reduced
 * motion: the kit draws a still spark ring, nothing animates. `inspa:glint` names the element (`src`); `src: null`
 * clears it. Both are boxes in the overlay's layer: the app's DOM is untouched.
 *
 * Replaces the Ink v8 (I4) glint band: the master doc draws the comet, not a wash.
 */
import { OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

/** The chip's gap under the held element (DS-Canvas: the chip sits under the comet, its left edge on the box's). */
export const AGENTCHIP_GAP = 8;
/** The kit's `.k-agentchip` height. */
export const AGENTCHIP_HEIGHT = 22;
/** Who is named on the chip: `inspa:glint` does not say which agent runs yet. */
export const AGENT_NAME = "Agent";

/** `src/billing/InvoiceDetail.tsx:12:3` → `InvoiceDetail.tsx`. */
export function fileOfSrc(src: string): string {
  const file = src.replace(/(:\d+)+$/, "");
  return file.slice(file.lastIndexOf("/") + 1);
}

export function installGlint(ctx: OverlayContext): OverlayFeature {
  const { doc, layer, schedule } = ctx;
  const comet = doc.createElement("div");
  comet.setAttribute(OVERLAY_ATTRIBUTE, "agent");
  comet.className = "k-agent";
  comet.style.cssText = "position:fixed;display:none;";
  const chip = doc.createElement("div");
  chip.setAttribute(OVERLAY_ATTRIBUTE, "agentchip");
  chip.className = "k-agentchip";
  chip.style.cssText = "position:fixed;left:0;top:0;display:none;";
  const who = doc.createElement("b");
  who.textContent = AGENT_NAME;
  const what = doc.createElement("span");
  chip.append(who, what);
  layer.append(comet, chip);
  let src: string | null = null;
  const find = (): Element | null => {
    if (!src) return null;
    const [file, line] = src.split(":");
    for (const el of doc.querySelectorAll("[data-inspa-src]")) {
      const at = el.getAttribute("data-inspa-src") ?? "";
      if (at === src || (line !== undefined && at.startsWith(`${file}:${line}:`))) return el;
    }
    return null;
  };
  const hide = () => {
    comet.style.display = "none";
    chip.style.display = "none";
  };
  return {
    onMessage: {
      "inspa:glint": (data) => {
        src = typeof data.src === "string" && data.src ? data.src : null;
        what.textContent = src ? `Editing ${fileOfSrc(src)}` : "";
        schedule();
      },
    },
    render() {
      const el = find();
      const r = el?.getBoundingClientRect();
      if (!r || (!r.width && !r.height)) return hide();
      Object.assign(comet.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      // Under the element, inside the viewport: above it when there is no room below.
      const vh = doc.defaultView?.innerHeight ?? Infinity;
      const below = r.bottom + AGENTCHIP_GAP;
      const top = below + AGENTCHIP_HEIGHT <= vh ? below : Math.max(0, r.top - AGENTCHIP_GAP - AGENTCHIP_HEIGHT);
      chip.style.display = "";
      chip.style.transform = `translate(${Math.max(0, r.left)}px, ${top}px)`;
    },
    dispose() {
      comet.remove();
      chip.remove();
    },
  };
}

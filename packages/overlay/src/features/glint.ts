/**
 * The agent working (#63, the master doc's canvas and agent kit, DS-Canvas "Agent working"): while a run holds an
 * element, the spark comet (`.k-agent`, @inspa/kit/canvas.css: a conic gradient of spark colours, a lap every 1.6 s,
 * linear) orbits it, and the agent chip (`.k-agentchip`) under it names the agent and the file it is editing. Reduced
 * motion: the kit draws a still spark ring, nothing animates. `inspa:glint` names the element (`src`) and the agent
 * (`agent`, "Agent" when it does not say); `src: null` clears it. Both are boxes in the overlay's layer: the app's DOM
 * is untouched.
 *
 * "Blue is you. The spark is the agent": while the comet is on a selected element the blue leaves it (`holds`, asked
 * by client.ts before it places the selection), and it comes back when the run lets go.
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
/** Who the chip names when `inspa:glint` does not say which agent runs. */
export const AGENT_NAME = "Agent";
/** The longest agent name the chip shows; a longer one is cut with an ellipsis. */
export const AGENT_NAME_MAX = 40;

/** `src/billing/InvoiceDetail.tsx:12:3` → `InvoiceDetail.tsx`. */
export function fileOfSrc(src: string): string {
  const file = src.replace(/(:\d+)+$/, "");
  return file.slice(file.lastIndexOf("/") + 1);
}

/** The name on the chip: the message's `agent` on one line and capped, or "Agent" when it names none. */
export function agentName(agent: unknown): string {
  const name = typeof agent === "string" ? agent.trim().replace(/\s+/g, " ") : "";
  if (!name) return AGENT_NAME;
  return name.length > AGENT_NAME_MAX ? `${name.slice(0, AGENT_NAME_MAX - 1).trimEnd()}…` : name;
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
  /** `el`'s stamp is the held src, or the same file:line at any column when src has no column. */
  const matches = (el: Element): boolean => {
    if (!src) return false;
    const at = el.getAttribute("data-inspa-src") ?? "";
    const [file, line] = src.split(":");
    return at === src || (line !== undefined && at.startsWith(`${file}:${line}:`));
  };
  /** The element the run holds: the first stamped one that matches. */
  const find = (): Element | null => {
    if (!src) return null;
    for (const el of doc.querySelectorAll("[data-inspa-src]")) if (matches(el)) return el;
    return null;
  };
  /** The comet's box, or null when it is not drawn (nothing held, or the element has no box). */
  const boxOf = (el: Element | null): DOMRect | null => {
    const r = el?.getBoundingClientRect();
    return r && (r.width || r.height) ? r : null;
  };
  const hide = () => {
    comet.style.display = "none";
    chip.style.display = "none";
  };
  return {
    onMessage: {
      "inspa:glint": (data) => {
        src = typeof data.src === "string" && data.src ? data.src : null;
        who.textContent = agentName(data.agent);
        what.textContent = src ? `Editing ${fileOfSrc(src)}` : "";
        schedule();
      },
    },
    // Cheap for an element the run does not hold: the page is searched only when `el`'s own stamp matches.
    holds: (el) => matches(el) && find() === el && boxOf(el) !== null,
    render() {
      const r = boxOf(find());
      if (!r) return hide();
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

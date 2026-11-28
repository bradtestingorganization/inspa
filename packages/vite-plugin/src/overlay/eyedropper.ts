/**
 * Eyedropper pick mode (#382), the overlay side.
 *
 * While on (`inspa:eyedropper` with `on: true`), hovering outlines the
 * stamped element under the pointer with a swatch label and posts
 * `inspa:eyedropper-sample` (`hover`) with its computed text, background and
 * border colours; a click posts `pick` and turns pick mode off; Esc posts
 * `cancel` and turns it off. The app never sees the clicks, and pick mode never
 * selects anything: the selection stays what it was.
 *
 * client.ts owns the event listeners and hands each event to `handle` first;
 * everything else is here. Token matching happens in the UI
 * (`packages/ui/src/eyedropperModel.ts`), so this module only reads colours.
 */
import type { MessageHandlers } from "./features.js";
import { pointedTarget } from "./pointed.js";
import { PROTOCOL_VERSION, type ColorSample, type EyedropperSampleMessage } from "./protocol.js";

/** The outline colour of the element under the eyedropper. */
export const EYEDROPPER_ACCENT = "#0F9D58";

/** Computed style reader (window.getComputedStyle, or a stub in tests). */
type StyleOf = (el: Element) => Pick<CSSStyleDeclaration, "getPropertyValue">;

/**
 * An element's colours: text, background, and the top border's colour when the
 * border is visible (width > 0 and a style other than none/hidden), else "".
 */
export function readColors(el: Element, styleOf: StyleOf): Pick<ColorSample, "text" | "background" | "border"> {
  const cs = styleOf(el);
  const get = (p: string) => (cs.getPropertyValue(p) || "").trim();
  const width = parseFloat(get("border-top-width")) || 0;
  const style = get("border-top-style");
  const visible = width > 0 && style !== "none" && style !== "hidden" && style !== "";
  return { text: get("color"), background: get("background-color"), border: visible ? get("border-top-color") : "" };
}

export interface EyedropperDeps {
  doc: Document;
  /** The overlay's fixed layer; the eyedropper adds its outline and swatch label to it. */
  layer: HTMLElement;
  post: (msg: EyedropperSampleMessage) => void;
  /** The nearest stamped element for an event target (the overlay's `findStamped`). */
  findStamped: (node: EventTarget | null) => Element | null;
  /** `src`, `component`, `usage`, `tag` and `label` of a stamped element. */
  describe: (el: Element) => Pick<ColorSample, "src" | "component" | "usage" | "tag" | "label">;
  styleOf: StyleOf;
  /** Take keyboard focus into the app frame (so Esc reaches the overlay). */
  focus?: () => void;
}

export interface Eyedropper {
  /** `inspa:eyedropper`. */
  readonly onMessage: MessageHandlers;
  readonly on: boolean;
  setOn(on: boolean): void;
  /** Handle a pointer/mouse/key event while on: true when it was consumed (client.ts stops there). */
  handle(e: Event): boolean;
  /** Re-place the outline after scroll/resize. */
  render(): void;
  destroy(): void;
}

const MOUSE_DOWN = new Set(["mousedown", "pointerdown"]);
const BLOCKED = new Set(["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "contextmenu"]);

export function createEyedropper(deps: EyedropperDeps): Eyedropper {
  const { doc, layer, post } = deps;
  let on = false;
  let hovered: Element | null = null;
  let lastHover = "";

  const box = doc.createElement("div");
  box.setAttribute("data-inspa-overlay", "eyedropper");
  box.style.cssText = `position:absolute;display:none;box-sizing:border-box;pointer-events:none;border:2px solid ${EYEDROPPER_ACCENT};border-radius:2px;`;
  const label = doc.createElement("div");
  label.setAttribute("data-inspa-overlay", "eyedropper-label");
  label.style.cssText = `position:absolute;display:none;pointer-events:none;background:#1a1d24;color:#fff;font:500 11px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:3px 6px;border-radius:4px;white-space:nowrap;`;
  layer.append(box, label);

  const sample = (el: Element): ColorSample => ({ ...deps.describe(el), ...readColors(el, deps.styleOf) });

  function swatch(color: string, name: string): HTMLElement[] {
    const chip = doc.createElement("span");
    chip.style.cssText = "display:inline-block;width:10px;height:10px;margin:0 3px -1px 6px;border:1px solid #fff8;border-radius:2px;";
    chip.style.background = color;
    const text = doc.createElement("span");
    text.textContent = name;
    return [chip, text];
  }

  function render() {
    if (!on || !hovered || !hovered.isConnected) {
      box.style.display = "none";
      label.style.display = "none";
      return;
    }
    const r = hovered.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    const c = readColors(hovered, deps.styleOf);
    label.replaceChildren(...swatch(c.text, "text"), ...swatch(c.background, "bg"), ...(c.border ? swatch(c.border, "border") : []));
    label.style.display = "block";
    label.style.left = `${Math.max(0, r.left)}px`;
    label.style.top = `${r.top >= 24 ? r.top - 24 : r.bottom + 4}px`;
  }

  function hover(el: Element | null) {
    hovered = el;
    const s = el ? sample(el) : null;
    const json = JSON.stringify(s);
    if (json !== lastHover) {
      lastHover = json;
      post({ type: "inspa:eyedropper-sample", version: PROTOCOL_VERSION, event: "hover", sample: s });
    }
    render();
  }

  function setOn(next: boolean) {
    if (next === on) return;
    on = next;
    hovered = null;
    lastHover = "";
    doc.documentElement?.style.setProperty("cursor", on ? "crosshair" : "");
    if (!on) doc.documentElement?.style.removeProperty("cursor");
    render();
  }

  function handle(e: Event): boolean {
    if (!on) return false;
    if (e.type === "keydown" || e.type === "keyup") {
      const ke = e as KeyboardEvent;
      if (ke.key !== "Escape") return false;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "keydown") {
        setOn(false);
        post({ type: "inspa:eyedropper-sample", version: PROTOCOL_VERSION, event: "cancel", sample: null });
      }
      return true;
    }
    if (e.type === "mouseover" || e.type === "mousemove") {
      hover(deps.findStamped(pointedTarget(e)));
      return true;
    }
    if (e.type === "pointermove") return true;
    if (e.type === "mouseout") {
      if (!(e as MouseEvent).relatedTarget) hover(null);
      return true;
    }
    if (BLOCKED.has(e.type)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (MOUSE_DOWN.has(e.type)) deps.focus?.();
      if (e.type === "click") {
        const el = deps.findStamped(pointedTarget(e));
        if (el) {
          const s = sample(el);
          setOn(false);
          post({ type: "inspa:eyedropper-sample", version: PROTOCOL_VERSION, event: "pick", sample: s });
        }
      }
      return true;
    }
    return false;
  }

  return {
    onMessage: { "inspa:eyedropper": (data) => setOn(data.on === true) },
    get on() {
      return on;
    },
    setOn,
    handle,
    render,
    destroy() {
      setOn(false);
      box.remove();
      label.remove();
    },
  };
}

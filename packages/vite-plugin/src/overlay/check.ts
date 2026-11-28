/**
 * Design check on the live screen (#1376), the overlay side.
 *
 * The UI sends the off-system values it found (`inspa:check-marks`: it has the tokens, the
 * overlay does not). For each mark this module finds the rendered elements at the mark's source
 * location that really have the value, outlines them in the warn colour and puts one tag
 * (`13px → space-3`) on the first, so the number of tags is the number on the UI's chip.
 *
 * Pointing at a tag previews the mark's fix on the page (client.ts lends the Inspector's preview
 * sheet through `preview`) and tells the UI (`inspa:check-hover`); leaving restores the page.
 * Clicking a tag asks the UI to write the fix (`inspa:check-apply`). The app sees none of these
 * clicks, and the selection is left alone.
 *
 * The outline is a plain 1.5px stroke in `CHECK_WARN`: never the accent, never the spark.
 */
import { hidden } from "./audit.js";
import { CHECK_WARN, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE } from "./constants.js";
import type { MessageHandlers } from "./features.js";
import {
  AUDIT_PROPERTIES,
  CHECK_FIX_PROPERTIES,
  MAX_CHECK_MARKS,
  PROTOCOL_VERSION,
  type AuditProperty,
  type CheckApplyMessage,
  type CheckHoverMessage,
  type CheckMark,
  type StyleChange,
} from "./protocol.js";

export interface CheckOverlayDeps {
  doc: Document;
  win: Window;
  /** The overlay's fixed layer; outlines and tags are added to it. */
  layer: HTMLElement;
  post: (msg: CheckHoverMessage | CheckApplyMessage) => void;
  /** Preview `change` on these elements of `src`; `null` restores what the page showed before. */
  preview: (target: { src: string; els: Element[]; change: StyleChange } | null) => void;
}

export interface CheckOverlay {
  /** `inspa:check-marks`, `inspa:check-hover`. */
  readonly onMessage: MessageHandlers;
  /** Marks are drawn. */
  readonly on: boolean;
  /** A fix is being previewed: the page's computed styles are not its real ones right now. */
  readonly previewing: boolean;
  /** `inspa:check-marks`: draw these (anything else, or none, removes them all). */
  set(marks: unknown): void;
  /** Preview this mark's fix (`null` restores the page). `tell` also posts `inspa:check-hover`. */
  hover(id: string | null, tell?: boolean): void;
  /** Handle a pointer event: true when it was on a tag and is consumed (client.ts stops there). */
  handle(e: Event): boolean;
  /** Re-place the outlines and tags after scroll, resize or a re-render. */
  render(): void;
  destroy(): void;
}

const TAG = "check-tag";
const TOKEN_VALUE = /^var\(--[A-Za-z0-9_-]+\)$/;

/** The usable marks in an `inspa:check-marks` message (it comes from another window: trust nothing). */
export function parseCheckMarks(value: unknown): CheckMark[] {
  if (!Array.isArray(value)) return [];
  const out: CheckMark[] = [];
  const seen = new Set<string>();
  for (const m of value as Array<Partial<CheckMark> | null>) {
    if (out.length >= MAX_CHECK_MARKS) break;
    if (!m || typeof m !== "object") continue;
    if (typeof m.id !== "string" || !m.id || seen.has(m.id)) continue;
    if (typeof m.src !== "string" || !m.src || typeof m.from !== "string" || typeof m.label !== "string") continue;
    if (!(AUDIT_PROPERTIES as readonly string[]).includes(m.prop as string)) continue;
    const fix = m.fix && typeof m.fix === "object" && CHECK_FIX_PROPERTIES.includes(m.fix.prop) && typeof m.fix.value === "string" && TOKEN_VALUE.test(m.fix.value) ? m.fix : undefined;
    seen.add(m.id);
    out.push({ id: m.id, src: m.src, prop: m.prop as AuditProperty, from: m.from, label: m.label.slice(0, 80), ...(fix ? { fix: { prop: fix.prop, value: fix.value } } : {}) });
  }
  return out;
}

/** The rendered elements each mark is on: stamped with its `src`, visible, and with `prop` computed to `from`. */
export function resolveCheckMarks(doc: Document, win: Window, marks: readonly CheckMark[]): Array<{ mark: CheckMark; els: Element[] }> {
  const bySrc = new Map<string, Element[]>();
  const wanted = new Set(marks.map((m) => m.src));
  const memo = new Map<Element, boolean>();
  for (const el of Array.from(doc.querySelectorAll(`[${SRC_ATTRIBUTE}]`))) {
    const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
    if (!wanted.has(src) || el.closest(`[${OVERLAY_ATTRIBUTE}]`) || hidden(el, win, memo)) continue;
    const list = bySrc.get(src);
    if (list) list.push(el);
    else bySrc.set(src, [el]);
  }
  return marks.map((mark) => ({
    mark,
    els: (bySrc.get(mark.src) ?? []).filter((el) => win.getComputedStyle(el).getPropertyValue(mark.prop).trim() === mark.from),
  }));
}

export function createCheckOverlay(deps: CheckOverlayDeps): CheckOverlay {
  const { doc, win, layer } = deps;
  let resolved: Array<{ mark: CheckMark; els: Element[] }> = [];
  /** One outline per marked element, and the tags of the marks whose first element it is. */
  let drawn: Array<{ el: Element; box: HTMLDivElement; tags: HTMLDivElement | null; ids: string[] }> = [];
  let hovered: string | null = null;
  let previewing = false;

  function clearDrawn() {
    for (const d of drawn) {
      d.box.remove();
      d.tags?.remove();
    }
    drawn = [];
  }

  function makeTag(mark: CheckMark): HTMLDivElement {
    const tag = doc.createElement("div");
    tag.setAttribute(OVERLAY_ATTRIBUTE, TAG);
    tag.setAttribute("data-check-id", mark.id);
    tag.textContent = mark.label;
    if (mark.fix) tag.title = `Click to use ${mark.fix.value}`;
    tag.style.cssText = `pointer-events:auto;cursor:${mark.fix ? "pointer" : "default"};padding:1px 6px;border-radius:3px;background:${CHECK_WARN};color:#fff;font:600 11px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;box-shadow:0 0 0 1px #fff;`;
    tag.addEventListener("mouseenter", () => hover(mark.id, true));
    tag.addEventListener("mouseleave", () => {
      if (hovered === mark.id) hover(null, true);
    });
    return tag;
  }

  function build() {
    clearDrawn();
    const byEl = new Map<Element, (typeof drawn)[number]>();
    for (const { mark, els } of resolved) {
      els.forEach((el, i) => {
        let d = byEl.get(el);
        if (!d) {
          if (byEl.size >= MAX_CHECK_MARKS) return;
          const box = doc.createElement("div");
          box.setAttribute(OVERLAY_ATTRIBUTE, "check");
          box.style.cssText = `position:absolute;display:none;box-sizing:border-box;pointer-events:none;border:1.5px solid ${CHECK_WARN};border-radius:2px;`;
          layer.appendChild(box);
          d = { el, box, tags: null, ids: [] };
          byEl.set(el, d);
        }
        d.ids.push(mark.id);
        if (i > 0) return; // the tag goes on the first element only: one tag per finding
        if (!d.tags) {
          d.tags = doc.createElement("div");
          d.tags.setAttribute(OVERLAY_ATTRIBUTE, "check-tags");
          d.tags.style.cssText = "position:absolute;display:none;gap:3px;pointer-events:none;";
          layer.appendChild(d.tags);
        }
        d.tags.appendChild(makeTag(mark));
      });
    }
    drawn = [...byEl.values()];
  }

  function render() {
    for (const d of drawn) {
      if (!d.el.isConnected) {
        d.box.style.display = "none";
        if (d.tags) d.tags.style.display = "none";
        continue;
      }
      const r = d.el.getBoundingClientRect();
      const hot = hovered !== null && d.ids.includes(hovered);
      d.box.style.display = "block";
      d.box.style.left = `${r.left}px`;
      d.box.style.top = `${r.top}px`;
      d.box.style.width = `${r.width}px`;
      d.box.style.height = `${r.height}px`;
      d.box.style.borderWidth = hot ? "2px" : "1.5px";
      d.box.style.background = hot ? `${CHECK_WARN}1f` : "none";
      if (d.tags) {
        d.tags.style.display = "flex";
        d.tags.style.left = `${Math.max(0, r.left)}px`;
        // Above the element when there is room, else just inside its top edge.
        d.tags.style.top = `${r.top >= 22 ? r.top - 21 : Math.max(0, r.top) + 3}px`;
      }
    }
  }

  function hover(id: string | null, tell = false) {
    const entry = id ? resolved.find((x) => x.mark.id === id) : undefined;
    const next = entry ? entry.mark.id : null;
    if (next === hovered) return;
    hovered = next;
    const fix = entry?.mark.fix;
    const els = entry ? entry.els.filter((el) => el.isConnected) : [];
    previewing = !!(entry && fix && els.length);
    deps.preview(entry && fix && els.length ? { src: entry.mark.src, els, change: { prop: fix.prop, value: fix.value } } : null);
    if (tell) deps.post({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: next });
    render();
  }

  function set(value: unknown) {
    // New findings: whatever was previewed belongs to the old ones.
    if (hovered !== null) hover(null, true);
    const marks = parseCheckMarks(value);
    resolved = marks.length ? resolveCheckMarks(doc, win, marks) : [];
    build();
    render();
  }

  return {
    onMessage: {
      "inspa:check-marks": (data) => set(data.marks),
      "inspa:check-hover": (data) => hover(typeof data.id === "string" ? data.id : null),
    },
    get on() {
      return resolved.length > 0;
    },
    get previewing() {
      return previewing;
    },
    set,
    hover,
    handle(e) {
      const t = e.target as Element | null;
      const tag = t && typeof t.closest === "function" ? t.closest(`[${OVERLAY_ATTRIBUTE}="${TAG}"]`) : null;
      if (!tag) return false;
      // Never the app's, and no focus change: the UI's popover stays open while tags are clicked.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") {
        const mark = resolved.find((x) => x.mark.id === tag.getAttribute("data-check-id"))?.mark;
        if (mark?.fix) {
          hover(null, true);
          deps.post({ type: "inspa:check-apply", version: PROTOCOL_VERSION, id: mark.id });
        }
      }
      return true;
    },
    render,
    destroy() {
      if (hovered !== null) hover(null);
      resolved = [];
      clearDrawn();
    },
  };
}

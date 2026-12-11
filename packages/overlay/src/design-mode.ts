/**
 * Design mode (#190) inside the overlay (./client.ts): dragging the selection's resize / padding /
 * margin handles, dragging it among its flex/grid siblings, and ⌘/Ctrl+Alt+↑/↓ reorder (#340).
 * Drags preview with inline styles (or CSS `order`) and post `inspa:style-preview` /
 * `inspa:reorder-preview` when they end. Geometry: ./design.ts.
 */
import { ACCENT, COMPONENT_ATTRIBUTE, MARGIN_ACCENT, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "./constants.js";
import { type DragStart, type FlowAxis, type Handle, type Sides, type SpacingToken, changesFor, cursorFor, dragValue, flowAxis, handleLayout, hitTest, insertionIndex, reorderMove } from "./design.js";
import { findStamped, labelPosition, locationProof, toRect } from "./element.js";
import type { MessageHandlers } from "./features.js";
import { pointedTarget } from "./pointed.js";
import { type OverlayMode, type OverlayToUiMessage, PROTOCOL_VERSION, type StyleChange } from "./protocol.js";
import { callSite } from "./selection-key.js";
import { boxModel, px, readSpacingScale, sidesOf } from "./styles.js";

/** A design-mode drag: a handle, a press that may become a reorder, or a reorder. */
export type Drag =
  | { kind: "handle"; el: HTMLElement; handle: Handle; x: number; y: number; start: DragStart; css: string; scale: SpacingToken[]; changes: StyleChange[] }
  | { kind: "press"; el: HTMLElement; x: number; y: number }
  | {
      kind: "reorder";
      el: HTMLElement;
      siblings: HTMLElement[];
      axis: FlowAxis;
      drop: { neighbour: Element; before: boolean; order: number[]; list?: boolean } | null;
    };

/** What design mode needs from the overlay. */
export interface DesignModeHost {
  win: Window;
  post(msg: OverlayToUiMessage, targetOrigin?: string): void;
  doc: Document;
  /** The overlay's fixed layer: the handles, the label that follows a drag and the reorder drop line go in it. */
  layer: HTMLElement;
  makeLabel(): HTMLDivElement;
  mode(): OverlayMode;
  selected(): Element | null;
  setHovered(el: Element | null): void;
  schedule(): void;
  dropInspectorPreviews(): void;
  /** OV-9: the selection's text is being typed in place, so no handles show. */
  typing?(): boolean;
}

export type DesignMode = ReturnType<typeof createDesignMode>;

function zero(): Sides {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function createDesignMode(host: DesignModeHost) {
  const { win, doc, layer, post } = host;
  // Design mode (#190): one knob per handle, a label that follows the drag, and the reorder drop line.
  const knobs = new Map<Handle, HTMLDivElement>();
  for (const { handle } of handleLayout({ left: 0, top: 0, width: 0, height: 0, padding: zero(), margin: zero() })) {
    const k = doc.createElement("div");
    k.setAttribute(OVERLAY_ATTRIBUTE, "handle");
    k.setAttribute("data-handle", handle);
    const edge = /^resize-[nesw]$/.test(handle);
    const color = handle.startsWith("margin-") ? MARGIN_ACCENT : ACCENT;
    k.style.cssText = `position:absolute;display:none;box-sizing:border-box;pointer-events:auto;cursor:${cursorFor(handle)};margin:0;padding:0;${
      edge
        ? "background:transparent;border:0;"
        : handle.startsWith("resize-")
          ? `background:#fff;border:1.5px solid ${ACCENT};border-radius:1px;`
          : `background:${color};border:1px solid #fff;border-radius:3px;`
    }`;
    knobs.set(handle, k);
  }
  const dragLabel = host.makeLabel();
  dragLabel.setAttribute(OVERLAY_ATTRIBUTE, "drag-label");
  const dropLine = doc.createElement("div");
  dropLine.setAttribute(OVERLAY_ATTRIBUTE, "drop");
  dropLine.style.cssText = `position:absolute;display:none;pointer-events:none;background:${MARGIN_ACCENT};border-radius:1px;`;
  layer.append(...knobs.values(), dropLine, dragLabel);
  let drag: Drag | null = null;
  /** After a drag, the browser still sends a click: swallow it so it doesn't select what's under the pointer. */
  let suppressClick = false;
  /** Inline style of every element the overlay previewed on, before the first preview. */
  const originalCss = new Map<HTMLElement, string>();
  /** Elements given a CSS `order` by a reorder preview (#340: dropped on `inspa:clear-order`). */
  const ordered = new Set<HTMLElement>();

  function designTarget(el: Element) {
    const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
    return {
      src: el.getAttribute(SRC_ATTRIBUTE) ?? "",
      ...(usage ? { usage } : {}),
      component: el.getAttribute(COMPONENT_ATTRIBUTE) ?? "",
      tag: el.tagName.toLowerCase(),
    };
  }

  function remembered(el: HTMLElement) {
    if (!originalCss.has(el)) originalCss.set(el, el.style.cssText);
  }

  /** Put back every inline style the overlay changed (Discard, Apply, or the UI going away). */
  function discardPreview() {
    host.dropInspectorPreviews();
    cancelDrag();
    for (const [el, css] of originalCss) el.style.cssText = css;
    originalCss.clear();
    ordered.clear();
    host.schedule();
  }

  /** The flex/grid siblings `el` can be reordered among, in their current visual order, or null. */
  function reorderContext(el: Element): { siblings: HTMLElement[]; axis: FlowAxis } | null {
    const parent = el.parentElement;
    if (!parent) return null;
    const ps = win.getComputedStyle(parent);
    const axis = flowAxis({ display: ps.display, flexDirection: ps.flexDirection });
    if (!axis) return null;
    const kids = Array.from(parent.children).filter((c) => !c.hasAttribute(OVERLAY_ATTRIBUTE)) as HTMLElement[];
    if (kids.length < 2) return null;
    // A previous reorder preview set CSS `order`: work in what the designer sees.
    const siblings = kids
      .map((c, i) => ({ c, i, o: px(win.getComputedStyle(c).order) }))
      .sort((a, b) => a.o - b.o || a.i - b.i)
      .map((k) => k.c);
    return { siblings, axis };
  }

  function showDragLabel(text: string, x: number, y: number) {
    dragLabel.textContent = text;
    dragLabel.style.display = "block";
    const size = dragLabel.getBoundingClientRect();
    const pos = labelPosition(
      { left: x + 12, top: y + 30 },
      { width: size.width || text.length * 7, height: size.height || 18 },
      { width: win.innerWidth || Infinity, height: win.innerHeight || Infinity },
    );
    dragLabel.style.left = `${pos.left}px`;
    dragLabel.style.top = `${pos.top}px`;
  }

  function hideDragUi() {
    dragLabel.style.display = "none";
    dropLine.style.display = "none";
  }

  /**
   * Pointer/mouse down in design mode: start a handle drag, or a press that may become a reorder.
   * True if handled. Starts on pointerdown: once onBlocked cancels it, Chrome sends no mousedown/mouseup.
   */
  function designDown(me: MouseEvent): boolean {
    const selected = host.selected();
    if (host.mode() !== "design" || !selected || !selected.isConnected || me.button !== 0) return false;
    const el = selected as HTMLElement;
    const handle = hitTest(handleLayout(boxModel(el, win)), me.clientX, me.clientY);
    if (handle) {
      if (!drag) {
        const cs = win.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        drag = {
          kind: "handle",
          el,
          handle,
          x: me.clientX,
          y: me.clientY,
          start: {
            width: px(cs.width) || r.width,
            height: px(cs.height) || r.height,
            padding: sidesOf(cs, "padding"),
            margin: sidesOf(cs, "margin"),
          },
          css: el.style.cssText,
          scale: readSpacingScale(win),
          changes: [],
        };
        host.setHovered(null);
      }
      return true;
    }
    if (findStamped(pointedTarget(me)) === el && reorderContext(el)) {
      if (!drag) drag = { kind: "press", el, x: me.clientX, y: me.clientY };
      // Let onBlocked block it as usual; a press without movement is still a click (select).
      return false;
    }
    return false;
  }

  function moveDrag(me: MouseEvent) {
    if (!drag) return;
    if (me.buttons === 0 && typeof me.buttons === "number") {
      // Released outside the frame: finish where we are.
      endDrag();
      return;
    }
    if (drag.kind === "handle") {
      const d = drag;
      const raw = dragValue(d.handle, d.start, me.clientX - d.x, me.clientY - d.y);
      const { changes, label } = changesFor(d.handle, raw, d.scale, { all: me.altKey, free: me.shiftKey });
      remembered(d.el);
      d.el.style.cssText = d.css;
      for (const c of changes) d.el.style.setProperty(c.prop, c.value);
      d.changes = changes;
      showDragLabel(label, me.clientX, me.clientY);
      host.schedule();
      return;
    }
    if (drag.kind === "press") {
      if (Math.hypot(me.clientX - drag.x, me.clientY - drag.y) < 4) return;
      const ctx = reorderContext(drag.el);
      if (!ctx) {
        drag = null;
        return;
      }
      drag = { kind: "reorder", el: drag.el, siblings: ctx.siblings, axis: ctx.axis, drop: null };
      host.setHovered(null);
      host.schedule();
    }
    const d = drag;
    const self = d.siblings.indexOf(d.el);
    const others = d.siblings.filter((c) => c !== d.el);
    const rects = others.map((c) => toRect(c));
    const index = insertionIndex(rects, { x: me.clientX, y: me.clientY }, d.axis);
    const move = reorderMove(d.siblings.length, self, index);
    d.drop = null;
    if (!move) {
      hideDragUi();
      return;
    }
    const before = move.before !== undefined;
    const neighbour = d.siblings[before ? move.before! : move.after!]!;
    const site = callSite(neighbour);
    // #340: siblings from the same source line come from a list (`.map`): offer reordering the data.
    const list = !!site && site === callSite(d.el);
    const ok = !!site && !list;
    // Drop line on the neighbour's leading (before) or trailing (after) edge.
    const r = neighbour.getBoundingClientRect();
    const vertical = d.axis !== "y";
    dropLine.style.display = "block";
    dropLine.style.opacity = ok || list ? "1" : "0.35";
    if (vertical) {
      dropLine.style.left = `${(before ? r.left : r.right) - 1.5}px`;
      dropLine.style.top = `${r.top}px`;
      dropLine.style.width = "3px";
      dropLine.style.height = `${r.height}px`;
    } else {
      dropLine.style.left = `${r.left}px`;
      dropLine.style.top = `${(before ? r.top : r.bottom) - 1.5}px`;
      dropLine.style.width = `${r.width}px`;
      dropLine.style.height = "3px";
    }
    const name = neighbour.getAttribute(COMPONENT_ATTRIBUTE) || neighbour.tagName.toLowerCase();
    showDragLabel(
      ok
        ? `move ${before ? "before" : "after"} <${name}>`
        : list
          ? "from a list: reorder the data instead?"
          : "can't move here: not in your code",
      me.clientX,
      me.clientY,
    );
    if (ok || list) d.drop = { neighbour, before, order: move.order, ...(list ? { list } : {}) };
  }

  function endDrag() {
    const d = drag;
    drag = null;
    hideDragUi();
    if (!d) return;
    if (d.kind === "press") return; // a plain click: onBlocked selects as usual
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (d.kind === "handle") {
      if (d.changes.length) {
        post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...designTarget(d.el), changes: d.changes });
      }
    } else if (d.drop) {
      postReorder(d.el, d.drop.neighbour, d.drop.before, "drag", d.drop.list ? null : { siblings: d.siblings, order: d.drop.order });
    }
    host.schedule();
  }

  /**
   * Preview a reorder with CSS `order` (unless it's a list item, or `preview` is null) and tell
   * the UI, which moves the JSX (#340).
   */
  function postReorder(
    el: HTMLElement,
    neighbour: Element,
    before: boolean,
    via: "drag" | "key",
    preview: { siblings: HTMLElement[]; order: number[] } | null,
  ) {
    const site = callSite(neighbour)!;
    const list = site === callSite(el);
    if (preview && !list) {
      preview.siblings.forEach((c, i) => {
        remembered(c);
        ordered.add(c);
        c.style.setProperty("order", String(preview.order[i]));
      });
    }
    // #1754: both places with the selection tokens the page can make for them now (the sibling is not the selection).
    const tokens = { ...locationProof(el).tokens, ...locationProof(neighbour).tokens };
    post({
      type: "inspa:reorder-preview",
      version: PROTOCOL_VERSION,
      ...designTarget(el),
      ...(before ? { beforeSrc: site } : { afterSrc: site }),
      ...(Object.keys(tokens).length ? { tokens } : {}),
      siblingComponent: neighbour.getAttribute(COMPONENT_ATTRIBUTE) ?? "",
      via,
      ...(list ? { list } : {}),
    });
  }

  /** #340: drop the CSS `order` previews (the move is in the source now, or was refused). */
  function clearOrder() {
    for (const el of ordered) el.style.removeProperty("order");
    ordered.clear();
    host.schedule();
  }

  /**
   * ⌘/Ctrl+Alt+↑/↓ (#340): move the selection one place among its siblings, in what the
   * designer sees (a previous `order` preview counts). Previewed with CSS `order` in a
   * flex/grid parent; elsewhere the move shows when the source changes.
   */
  function moveSelection(dir: -1 | 1) {
    const current = host.mode();
    const selected = host.selected();
    if ((current !== "edit" && current !== "design") || !selected || !selected.isConnected) return;
    const el = selected as HTMLElement;
    const ctx = reorderContext(el);
    const siblings =
      ctx?.siblings ??
      ((el.parentElement ? Array.from(el.parentElement.children) : []).filter((c) => !c.hasAttribute(OVERLAY_ATTRIBUTE)) as HTMLElement[]);
    const self = siblings.indexOf(el);
    const neighbour = siblings[self + dir];
    if (self < 0 || !neighbour || !callSite(neighbour) || !callSite(el)) return;
    const move = reorderMove(siblings.length, self, self + dir);
    postReorder(el, neighbour, dir < 0, "key", ctx && move ? { siblings, order: move.order } : null);
  }

  /** Esc during a drag: put the element back the way it was before this drag. */
  function cancelDrag() {
    const d = drag;
    drag = null;
    hideDragUi();
    if (d?.kind === "handle") d.el.style.cssText = d.css;
    host.schedule();
  }

  /** Design mode: knobs around the selection (hidden while reordering, so the element can be seen moving, and while typing). */
  function renderHandles() {
    const selected = host.selected();
    const show = host.mode() === "design" && !!selected && selected.isConnected && drag?.kind !== "reorder" && !host.typing?.();
    if (!show) {
      for (const k of knobs.values()) k.style.display = "none";
      return;
    }
    for (const r of handleLayout(boxModel(selected!, win))) {
      const k = knobs.get(r.handle)!;
      k.style.display = r.width > 0 && r.height > 0 ? "block" : "none";
      k.style.left = `${r.left}px`;
      k.style.top = `${r.top}px`;
      k.style.width = `${r.width}px`;
      k.style.height = `${r.height}px`;
    }
  }

  const onMessage: MessageHandlers = {
    "inspa:discard-preview": () => discardPreview(),
    "inspa:clear-order": () => clearOrder(),
    "inspa:move-selection": (data) => {
      if (data.dir === -1 || data.dir === 1) moveSelection(data.dir);
    },
  };

  return {
    onMessage,
    render: renderHandles,
    /** The drag in progress (a handle, a press that may become a reorder, or a reorder), if any. */
    get drag(): Drag | null {
      return drag;
    },
    set drag(d: Drag | null) {
      drag = d;
    },
    /** After a drag, the browser still sends a click: swallow it so it doesn't select what's under the pointer. */
    get suppressClick() {
      return suppressClick;
    },
    set suppressClick(on: boolean) {
      suppressClick = on;
    },
    discardPreview,
    designDown,
    moveDrag,
    endDrag,
    clearOrder,
    moveSelection,
    cancelDrag,
  };
}

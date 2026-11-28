/**
 * Live presence on previews (#739), the overlay side.
 *
 * `inspa:watch-pointer` (`on`) makes the overlay post `inspa:pointer` to
 * the asking origin at most once per animation frame while the pointer moves
 * over the page, and `cursor: null` when it leaves. A cursor carries page
 * coordinates and, when the pointer is over a stamped element, an anchor: the
 * element's `data-inspa-src`, which of the elements with that src it is
 * (document order), and where in its box (0..1). The anchor is what lines a
 * cursor up across window sizes: the receiving overlay finds the same element
 * on its own page and puts the cursor at the same spot in it.
 *
 * `inspa:peer-cursors` lists other people's cursors (name, colour, cursor);
 * the overlay draws each as a pointer arrow with a name label in its fixed,
 * pointer-events: none layer and keeps them in place through scroll, resize
 * and re-renders. `cursors: []` removes them. Names only ever go into
 * `textContent`.
 *
 * Cost: one `getBoundingClientRect` per drawn cursor per frame, and element
 * lookups only when a cursor's anchor changes or its element is re-rendered.
 */
import type { MessageHandlers } from "./features.js";
import { pointedNode } from "./pointed.js";
import { PROTOCOL_VERSION, type PeerCursor, type PointerCursor, type PointerMessage } from "./protocol.js";

const SRC_ATTRIBUTE = "data-inspa-src";
/** Most peer cursors drawn at once. */
export const MAX_PEER_CURSORS = 30;

/** A CSS attribute-selector string literal for `v`. */
const cssString = (v: string) => `"${v.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;

/** The stamped elements with exactly this src, in document order. */
function withSrc(doc: Document, src: string): Element[] {
  try {
    return Array.from(doc.querySelectorAll(`[${SRC_ATTRIBUTE}=${cssString(src)}]`));
  } catch {
    return [];
  }
}

/** Anchor for a pointer at client (x, y) over the stamped element `el`. */
export function anchorFor(doc: Document, el: Element, clientX: number, clientY: number): PointerCursor["anchor"] | undefined {
  const src = el.getAttribute(SRC_ATTRIBUTE);
  if (!src) return undefined;
  const n = withSrc(doc, src).indexOf(el);
  if (n < 0) return undefined;
  const r = el.getBoundingClientRect();
  const frac = (v: number, size: number) => (size > 0 ? Math.min(1, Math.max(0, v / size)) : 0);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { src, n, fx: round(frac(clientX - r.left, r.width)), fy: round(frac(clientY - r.top, r.height)) };
}

/** The element an anchor names on this page, or null. */
export function resolveAnchor(doc: Document, anchor: { src: string; n: number }): Element | null {
  return withSrc(doc, anchor.src)[anchor.n] ?? null;
}

export interface PresenceDeps {
  doc: Document;
  win: Window;
  /** The overlay's fixed layer; cursors are drawn into it. */
  layer: HTMLElement;
  post: (msg: PointerMessage, origin: string) => void;
  /** The nearest stamped element for an event target (the overlay's `findStamped`). */
  findStamped: (node: EventTarget | null) => Element | null;
}

export interface Presence {
  /** `inspa:watch-pointer`, `inspa:peer-cursors`. */
  readonly onMessage: MessageHandlers;
  /** Start (an origin) or stop (null) posting `inspa:pointer`. */
  watch(origin: string | null): void;
  setPeers(raw: unknown): void;
  /** Re-place the cursors (scroll, resize, re-render). */
  render(): void;
  destroy(): void;
}

interface Drawn {
  peer: PeerCursor;
  el: Element | null;
  key: string;
  node: HTMLDivElement;
  label: HTMLDivElement;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Validate an `inspa:peer-cursors` list (it came from other people, via the parent). */
export function parsePeers(raw: unknown): PeerCursor[] {
  if (!Array.isArray(raw)) return [];
  const out: PeerCursor[] = [];
  for (const p of raw) {
    if (out.length >= MAX_PEER_CURSORS) break;
    if (!p || typeof p !== "object") continue;
    const { id, name, color, x, y, anchor } = p as Record<string, unknown>;
    if (typeof id !== "string" || !id || num(x) === null || num(y) === null) continue;
    const peer: PeerCursor = {
      id: id.slice(0, 64),
      name: typeof name === "string" ? name.slice(0, 80) : "",
      color: typeof color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : "#2B59FF",
      x: num(x)!,
      y: num(y)!,
    };
    const a = anchor as Record<string, unknown> | undefined;
    if (a && typeof a === "object" && typeof a.src === "string" && Number.isInteger(a.n) && num(a.fx) !== null && num(a.fy) !== null) {
      peer.anchor = { src: a.src, n: a.n as number, fx: num(a.fx)!, fy: num(a.fy)! };
    }
    out.push(peer);
  }
  return out;
}

export function createPresence({ doc, win, layer, post, findStamped }: PresenceDeps): Presence {
  let origin: string | null = null;
  let pending: { x: number; y: number; target: EventTarget | null } | null = null;
  let frame = 0;
  let drawn: Drawn[] = [];

  const raf = (fn: () => void) => (typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(fn) : (fn(), 0));

  function flush() {
    frame = 0;
    if (!origin || !pending) return;
    const { x, y, target } = pending;
    pending = null;
    const el = findStamped(pointedNode(target, x, y)); // what hover would show there (#1763)
    const anchor = el ? anchorFor(doc, el, x, y) : undefined;
    const cursor: PointerCursor = { x: Math.round(x + (win.scrollX || 0)), y: Math.round(y + (win.scrollY || 0)), ...(anchor ? { anchor } : {}) };
    post({ type: "inspa:pointer", version: PROTOCOL_VERSION, cursor }, origin);
  }

  const onMove = (e: Event) => {
    if (!origin) return;
    const pe = e as PointerEvent;
    pending = { x: pe.clientX, y: pe.clientY, target: pe.target };
    if (!frame) frame = raf(flush);
  };
  const onOut = (e: Event) => {
    if (!origin || (e as MouseEvent).relatedTarget) return;
    pending = null;
    post({ type: "inspa:pointer", version: PROTOCOL_VERSION, cursor: null }, origin);
  };
  const opts = { capture: true, passive: true } as const;
  win.addEventListener("pointermove", onMove, opts);
  win.addEventListener("mouseout", onOut, opts);

  function makeNode(): { node: HTMLDivElement; label: HTMLDivElement } {
    const node = doc.createElement("div");
    node.setAttribute("data-inspa-overlay", "peer-cursor");
    node.style.cssText = "position:absolute;left:0;top:0;width:12px;height:12px;display:none;pointer-events:none;margin:0;padding:0;will-change:transform;";
    const arrow = doc.createElement("div");
    // A pointer arrow: a rotated square with one rounded corner, tip at (0, 0).
    arrow.style.cssText =
      "position:absolute;left:0;top:0;width:12px;height:12px;margin:0;padding:0;border-radius:0 50% 50% 50%;border:1.5px solid #fff;box-sizing:border-box;box-shadow:0 1px 2px rgba(0,0,0,.35);";
    const label = doc.createElement("div");
    label.style.cssText =
      "position:absolute;left:12px;top:12px;margin:0;padding:1px 6px;border-radius:4px;color:#fff;white-space:nowrap;font:600 11px/16px ui-sans-serif,system-ui,sans-serif;box-shadow:0 1px 2px rgba(0,0,0,.3);";
    node.append(arrow, label);
    layer.append(node);
    return { node, label };
  }

  function setPeers(raw: unknown) {
    const peers = parsePeers(raw);
    const old = new Map(drawn.map((d) => [d.peer.id, d]));
    const next: Drawn[] = [];
    for (const peer of peers) {
      const key = peer.anchor ? `${peer.anchor.src}\n${peer.anchor.n}` : "";
      let d = old.get(peer.id);
      old.delete(peer.id);
      if (!d) d = { peer, el: null, key: "\u0000", ...makeNode() };
      if (d.key !== key) {
        d.key = key;
        d.el = peer.anchor ? resolveAnchor(doc, peer.anchor) : null;
      }
      d.peer = peer;
      d.node.setAttribute("data-peer-id", peer.id);
      d.node.setAttribute("data-peer-name", peer.name);
      (d.node.firstChild as HTMLElement).style.background = peer.color;
      d.label.style.background = peer.color;
      if (d.label.textContent !== peer.name) d.label.textContent = peer.name;
      next.push(d);
    }
    for (const d of old.values()) d.node.remove();
    drawn = next;
    render();
  }

  function render() {
    for (const d of drawn) {
      const { peer } = d;
      if (peer.anchor && d.el && !d.el.isConnected) d.el = resolveAnchor(doc, peer.anchor);
      let left: number;
      let top: number;
      if (peer.anchor && d.el) {
        const r = d.el.getBoundingClientRect();
        left = r.left + peer.anchor.fx * r.width;
        top = r.top + peer.anchor.fy * r.height;
      } else {
        left = peer.x - (win.scrollX || 0);
        top = peer.y - (win.scrollY || 0);
      }
      d.node.style.display = "block";
      d.node.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      d.node.setAttribute("data-anchored", peer.anchor && d.el ? "true" : "false");
    }
  }

  function watch(o: string | null) {
    origin = o;
    pending = null;
  }

  return {
    onMessage: {
      "inspa:watch-pointer": (data, e) => {
        const ok = typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin);
        watch(data.on === true && ok ? e.origin : null);
      },
      "inspa:peer-cursors": (data) => {
        setPeers(data.cursors);
      },
    },
    watch,
    setPeers,
    render,
    destroy() {
      win.removeEventListener("pointermove", onMove, opts);
      win.removeEventListener("mouseout", onOut, opts);
      if (frame && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
      for (const d of drawn) d.node.remove();
      drawn = [];
    },
  };
}

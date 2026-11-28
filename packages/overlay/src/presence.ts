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
 * the overlay draws each as the canvas kit's `.k-cursor` (#63, the master
 * doc's DS-Canvas "Presence" and C08: an svg arrow and the name on a label, in
 * the person's colour from the fixed set `--person-1..4`) in its fixed,
 * pointer-events: none layer and keeps them in place through scroll, resize
 * and re-renders. `cursors: []` removes them. Names only ever go into
 * `textContent`. Blue means selected only, so a peer is never drawn blue: a
 * colour that is one of the set picks it, any other colour gets a slot from
 * the peer's id (the same on every viewer's screen).
 *
 * Motion (docs/polish.md, Teammate cursors: drawn every frame, eased between
 * updates, spring, never teleport): an update moves the cursor on a spring
 * (stiffness 500, damping 40) from where it is drawn. The spring runs on the
 * cursor's offset from its target, so scrolling and layout changes still move
 * it with the page at once. A new cursor appears where it is. Under
 * `prefers-reduced-motion: reduce` (read once) updates jump.
 *
 * Cost: one `getBoundingClientRect` per drawn cursor per frame, and element
 * lookups only when a cursor's anchor changes or its element is re-rendered.
 */
import type { MessageHandlers } from "./features.js";
import { pointedNode } from "./pointed.js";
import { KIT_CSS } from "./kit-css.js";
import { PROTOCOL_VERSION, type PeerCursor, type PointerCursor, type PointerMessage } from "./protocol.js";

const SRC_ATTRIBUTE = "data-inspa-src";
/** Most peer cursors drawn at once. */
export const MAX_PEER_CURSORS = 30;

/** The cursor spring (docs/polish.md's motion tokens: cursor { 500, 40 }), unit mass. */
export const CURSOR_SPRING = { stiffness: 500, damping: 40 } as const;
/** The arrow's tip in its 16 px svg (the kit's path `M2 1...`): the node is shifted so the tip is on the point. */
const TIP = { x: 2, y: 1 };
const SVG_NS = "http://www.w3.org/2000/svg";
const ARROW_PATH = "M2 1l11 6-5 1.5L6 14z";

/** The fixed person colours (`--person-1..4`), read from the kit's tokens so they cannot drift. */
export const PERSON_COLOURS: readonly string[] = Array.from(KIT_CSS.matchAll(/--person-(\d+):\s*(#[0-9a-fA-F]{3,8})/g))
  .sort((a, b) => Number(a[1]) - Number(b[1]))
  .map((m) => m[2]!.toLowerCase());

/**
 * Which of the fixed person colours (1-based, the kit's `data-person`) a peer is drawn in: the one its colour names,
 * else a slot from its id, so every viewer sees the same person in the same colour.
 */
export function personSlot(peer: Pick<PeerCursor, "id" | "color">): number {
  const i = PERSON_COLOURS.indexOf(peer.color.toLowerCase());
  if (i >= 0) return i + 1;
  let h = 0;
  for (let k = 0; k < peer.id.length; k++) h = (h * 31 + peer.id.charCodeAt(k)) >>> 0;
  return (h % Math.max(1, PERSON_COLOURS.length)) + 1;
}

/** Advance one cursor's spring by `dt` seconds (small sub-steps, so a slow frame stays stable); settles to exactly 0. */
export function stepSpring(s: { off: { x: number; y: number }; vel: { x: number; y: number } }, dt: number): void {
  const { stiffness: k, damping: c } = CURSOR_SPRING;
  const n = Math.max(1, Math.ceil(dt * 240));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    for (const a of ["x", "y"] as const) {
      s.vel[a] += (-k * s.off[a] - c * s.vel[a]) * h;
      s.off[a] += s.vel[a] * h;
    }
  }
  if (Math.hypot(s.off.x, s.off.y) < 0.25 && Math.hypot(s.vel.x, s.vel.y) < 5) {
    s.off = { x: 0, y: 0 };
    s.vel = { x: 0, y: 0 };
  }
}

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
  label: HTMLSpanElement;
  /** Where the cursor was last drawn (client px), null before its first frame. */
  at: { x: number; y: number } | null;
  /** The spring: the drawn position minus the target, and its velocity (px/s). */
  off: { x: number; y: number };
  vel: { x: number; y: number };
  /** The peer's position changed since the last frame: ease from `at` to the new target. */
  retarget: boolean;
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
      color: typeof color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : "",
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

  const raf = (fn: (now: number) => void) =>
    typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(fn) : (fn(Date.now()), 0);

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

  // Read once (docs/polish.md). Without requestAnimationFrame there is no frame to ease on: updates jump, as under
  // reduced motion.
  const reduceMotion = (() => {
    try {
      return !!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  })();
  const springs = typeof win.requestAnimationFrame === "function" && !reduceMotion;
  let springFrame = 0;
  let lastTick = 0;
  let stepping = false;

  function makeNode(): { node: HTMLDivElement; label: HTMLSpanElement } {
    const node = doc.createElement("div");
    node.setAttribute("data-inspa-overlay", "peer-cursor");
    node.className = "k-cursor";
    // The kit lays it out and colours it; these inline ones must hold even without its sheet: never catch the
    // pointer, and the arrow's tip on the point.
    node.style.cssText = `position:absolute;left:0;top:0;display:none;pointer-events:none;margin:${-TIP.y}px 0 0 ${-TIP.x}px;padding:0;will-change:transform;`;
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ARROW_PATH);
    svg.append(path);
    const label = doc.createElement("span");
    node.append(svg, label);
    layer.append(node);
    return { node, label };
  }

  const samePlace = (a: PeerCursor, b: PeerCursor) =>
    a.x === b.x &&
    a.y === b.y &&
    a.anchor?.src === b.anchor?.src &&
    a.anchor?.n === b.anchor?.n &&
    a.anchor?.fx === b.anchor?.fx &&
    a.anchor?.fy === b.anchor?.fy;

  function setPeers(raw: unknown) {
    const peers = parsePeers(raw);
    const old = new Map(drawn.map((d) => [d.peer.id, d]));
    const next: Drawn[] = [];
    for (const peer of peers) {
      const key = peer.anchor ? `${peer.anchor.src}\n${peer.anchor.n}` : "";
      let d = old.get(peer.id);
      old.delete(peer.id);
      if (!d) d = { peer, el: null, key: "\u0000", at: null, off: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, retarget: false, ...makeNode() };
      else if (!samePlace(d.peer, peer)) d.retarget = true;
      if (d.key !== key) {
        d.key = key;
        d.el = peer.anchor ? resolveAnchor(doc, peer.anchor) : null;
      }
      d.peer = peer;
      d.node.setAttribute("data-peer-id", peer.id);
      d.node.setAttribute("data-peer-name", peer.name);
      d.node.setAttribute("data-person", String(personSlot(peer)));
      if (d.label.textContent !== peer.name) d.label.textContent = peer.name;
      next.push(d);
    }
    for (const d of old.values()) d.node.remove();
    drawn = next;
    render();
  }

  /** Where a peer's cursor belongs now (client px): on its anchor element when this page has it, else page coordinates. */
  function targetOf(d: Drawn): { x: number; y: number } {
    const { peer } = d;
    if (peer.anchor && d.el && !d.el.isConnected) d.el = resolveAnchor(doc, peer.anchor);
    if (peer.anchor && d.el) {
      const r = d.el.getBoundingClientRect();
      return { x: r.left + peer.anchor.fx * r.width, y: r.top + peer.anchor.fy * r.height };
    }
    return { x: peer.x - (win.scrollX || 0), y: peer.y - (win.scrollY || 0) };
  }

  const moving = (d: Drawn) => d.off.x !== 0 || d.off.y !== 0 || d.vel.x !== 0 || d.vel.y !== 0;

  function render() {
    let anyMoving = false;
    for (const d of drawn) {
      const t = targetOf(d);
      if (d.retarget) {
        d.retarget = false;
        // Ease from where it is drawn; an update while it is still travelling keeps its velocity.
        if (d.at && springs) d.off = { x: d.at.x - t.x, y: d.at.y - t.y };
        else {
          d.off = { x: 0, y: 0 };
          d.vel = { x: 0, y: 0 };
        }
      }
      const x = t.x + d.off.x;
      const y = t.y + d.off.y;
      d.at = { x, y };
      d.node.style.display = "";
      d.node.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      d.node.setAttribute("data-anchored", d.peer.anchor && d.el ? "true" : "false");
      if (moving(d)) anyMoving = true;
    }
    if (anyMoving && !springFrame) {
      // A new run of frames (none was queued, not even by the frame drawing now) has no previous frame time.
      if (!stepping) lastTick = 0;
      springFrame = raf(step);
    }
  }

  /** One frame of the cursor springs: move each offset toward 0, then draw. */
  function step(now: number) {
    springFrame = 0;
    const t = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    // The first frame after a start has no previous one: take a 60 Hz frame. A long gap (a hidden tab) is capped.
    const dt = Math.min(lastTick ? Math.max(0, t - lastTick) / 1000 : 1 / 60, 1 / 20);
    lastTick = t;
    for (const d of drawn) if (moving(d)) stepSpring(d, dt);
    stepping = true;
    try {
      render();
    } finally {
      stepping = false;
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
      if (typeof win.cancelAnimationFrame === "function") {
        if (frame) win.cancelAnimationFrame(frame);
        if (springFrame) win.cancelAnimationFrame(springFrame);
      }
      frame = springFrame = 0;
      for (const d of drawn) d.node.remove();
      drawn = [];
    },
  };
}

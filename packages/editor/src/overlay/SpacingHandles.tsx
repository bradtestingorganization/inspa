/**
 * OV-6 spacing handles (master doc › E06 Overlay): on the one selected flex or grid container, its padding bands and
 * the stripes in its gaps (the kit's .k-pad and .k-gap) that you drag. The value snaps token to token (⇧ lets any px
 * through, which Checks then flags as off-token); the label says it ("12 · space-3"). Mid-drag the frame previews the
 * value (`inspa:style-preview`); on release it is written through the inspector's direct style write
 * (`EditorCommands.writeStyle`), one History step. Esc cancels. Placed on the screen outside React, on every camera move.
 */
import "./handles.css";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { sideChange, tailwindSides, type Side } from "../inspector/designModel.js";
import { nearestToken, parseLength, scaleOf, type Token } from "../inspector/fieldModel.js";
import { isTailwind } from "../inspector/scope.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { createBridge, frameOrigin, type Bridge } from "./bridge.js";
import type { BoxTree } from "./hit.js";
import { markHandled, useOverlay, type ElementRef } from "./selection.js";

type Box = { x: number; y: number; width: number; height: number };
export type SpacingRegion = { key: string; kind: "pad" | "gap"; side?: Side; axis?: "x" | "y"; box: Box; px: number };
type Value = { px: number; token?: Token };
interface Drag {
  region: SpacingRegion;
  x: number;
  y: number;
  zoom: number;
  pointer: number;
  value?: Value;
}

/** A zero band still has this many screen px to grab. */
const MIN_HIT = 6;
const targetOf = (e: ElementRef) => ({
  src: e.src,
  component: e.isComponent ? e.name : "",
  tag: e.isComponent ? "" : e.name,
  ...(e.usage ? { usage: e.usage } : {}),
});

/** The value a drag of a space gives: the nearest token on the scale, or any whole px with ⇧ (or with no scale). */
export function snapSpace(px: number, scale: readonly Token[], free: boolean): Value {
  const v = Math.max(0, Math.round(px));
  const t = free || !scale.length ? null : nearestToken(v, scale);
  return t ? { px: t.px!, token: t } : { px: v };
}

/** "12 · space-3", or the bare px when it is no token. */
export const spaceLabel = (v: Value) => (v.token ? `${v.px} · ${v.token.name.replace(/^--/, "")}` : `${v.px}`);

/** The padding bands and gap stripes of `box` (in the frame's px), from its computed padding and its children's boxes. */
export function spacingRegions(box: Box, s: Record<string, string>, kids: readonly Box[]): SpacingRegion[] {
  const flow = /flex|grid/.test(s.display ?? "");
  const px = (v: string | undefined) => parseLength(v ?? "0px") ?? 0;
  const p = { top: px(s["padding-top"]), right: px(s["padding-right"]), bottom: px(s["padding-bottom"]), left: px(s["padding-left"]) };
  const inner = box.height - p.top - p.bottom;
  const out: SpacingRegion[] = [
    { key: "top", kind: "pad", side: "top", box: { x: box.x, y: box.y, width: box.width, height: p.top }, px: p.top },
    { key: "bottom", kind: "pad", side: "bottom", box: { x: box.x, y: box.y + box.height - p.bottom, width: box.width, height: p.bottom }, px: p.bottom },
    { key: "left", kind: "pad", side: "left", box: { x: box.x, y: box.y + p.top, width: p.left, height: inner }, px: p.left },
    { key: "right", kind: "pad", side: "right", box: { x: box.x + box.width - p.right, y: box.y + p.top, width: p.right, height: inner }, px: p.right },
  ];
  const [row = "0px", col = row] = (s.gap ?? "").trim().split(/\s+(?![^(]*\))/);
  const gapPx = { y: px(row), x: px(col) };
  (flow ? kids.slice(1) : []).forEach((b, i) => {
    const a = kids[i]!;
    const below = b.y - (a.y + a.height);
    const right = b.x - (a.x + a.width);
    if (below > 0.5 && b.x < a.x + a.width && a.x < b.x + b.width && gapPx.y > 0) {
      out.push({
        key: `gap${i}`,
        kind: "gap",
        axis: "y",
        box: { x: Math.min(a.x, b.x), y: a.y + a.height, width: Math.max(a.width, b.width), height: below },
        px: gapPx.y,
      });
    } else if (right > 0.5 && b.y < a.y + a.height && a.y < b.y + b.height && gapPx.x > 0) {
      out.push({
        key: `gap${i}`,
        kind: "gap",
        axis: "x",
        box: { x: a.x + a.width, y: Math.min(a.y, b.y), width: right, height: Math.max(a.height, b.height) },
        px: gapPx.x,
      });
    }
  });
  // A zero band has nothing to drag (and would sit on the resize edge): the inspector's fields set the first value.
  return out.filter((r) => r.kind === "gap" || r.px > 0);
}

/** The `gap` value after dragging one axis: `row col`, collapsed when they are equal. */
function gapValue(s: Record<string, string>, axis: "x" | "y", v: string): string {
  const [row = "0px", col = row] = (s.gap ?? "0px").trim().split(/\s+(?![^(]*\))/);
  // Both axes alike (the usual `gap: 16px`) stay one value; only a gap that already differs per axis keeps the other.
  if (row === col) return v;
  return (axis === "y" ? [v, col] : [row, v]).join(" ");
}

export function SpacingHandles({ treeOf }: { treeOf: (frameId: string) => BoxTree | undefined }) {
  const view = useViewApi();
  const commands = useCommands();
  const write = commands.writeStyle;
  const simple = useView((s) => s.depth === "draft");
  const selection = useOverlay((s) => s.selection);
  const interact = useOverlay((s) => s.interact);
  const tailwind = isTailwind(useSession((s) => s.facts.styling));
  const frames = useDoc((s) => s.frames);
  const sel = selection.length === 1 && !interact && !simple ? selection[0] : undefined;
  const frame = sel ? frames.find((f) => f.id === sel.frameId) : undefined;
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const bridge = useRef<Bridge | null>(null);
  const [styles, setStyles] = useState<Record<string, string> | null>(null);
  const [tokens, setTokens] = useState<readonly Token[]>([]);
  const [label, setLabel] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const key = sel ? `${sel.frameId}|${sel.src}|${sel.nth}` : "";
  const scale = useMemo(() => scaleOf(tokens.filter((t) => /space|spacing|gap|pad/i.test(t.name))), [tokens]);

  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commands]);

  // One bridge per selected element: a size change during a live preview (from our own drag, say) must never close
  // the bridge or clear `styles` and unmount the handle before pointerup fires.
  useEffect(() => {
    setStyles(null);
    if (!sel || !frame?.src) return;
    const origin = frameOrigin(frame.src, location.href);
    if (!origin) return;
    const iframe = () => {
      for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) {
        const win = f.dataset.frame === frame.id ? f.querySelector("iframe")?.contentWindow : null;
        if (win) return win;
      }
      return null;
    };
    const b = createBridge(window, iframe, origin);
    bridge.current = b;
    return () => {
      b.close();
      if (bridge.current === b) bridge.current = null;
    };
  }, [key, frame?.src]);

  // The element's computed padding and gap, asked when it (or its size, after a hot update) changes.
  useEffect(() => {
    const b = bridge.current;
    if (!sel || !b || drag.current) return;
    let live = true;
    void b.request({ type: "inspa:inspect", ...targetOf(sel), nth: sel.nth } as never, "inspa:styles", 4000).then((m) => {
      const s = (m as { styles?: Record<string, string> } | null)?.styles;
      if (live && s && !drag.current) setStyles(s);
    });
    return () => {
      live = false;
    };
  }, [key, frame?.src, tick, sel?.box.width, sel?.box.height]);

  // Padding bands on any box, gap stripes only where children flow (flex or grid).
  const container = !!styles && !/^(inline|none|contents)/.test(styles.display ?? "inline");
  const list = useMemo(() => {
    if (!sel || !styles || !container) return [];
    const tree = treeOf(sel.frameId);
    const node = tree?.nodes.find((n) => n.box.src === sel.src && n.box.x === sel.box.x && n.box.y === sel.box.y && n.box.width === sel.box.width);
    const kids = node && tree ? node.children.map((i) => tree.nodes[i]!.box) : [];
    return spacingRegions(sel.box, styles, kids);
  }, [sel, styles, container, treeOf]);

  const draw = () => {
    const el = layer.current;
    if (!el || !sel || !frame) return;
    const { x, y, zoom } = view.getState().camera;
    const d = drag.current;
    for (const r of list) {
      const n = el.querySelector<HTMLElement>(`[data-key="${r.key}"]`);
      if (!n) continue;
      let { box } = r;
      const dragged = !!d && d.region.key === r.key;
      // The band being dragged follows the pointer's value.
      if (dragged && d.value) {
        const grow = d.value.px - r.px;
        if (r.side === "top" || r.axis === "y") box = { ...box, height: box.height + grow };
        else if (r.side === "left" || r.axis === "x") box = { ...box, width: box.width + grow };
        else if (r.side === "bottom") box = { ...box, y: box.y - grow, height: box.height + grow };
        else box = { ...box, x: box.x - grow, width: box.width + grow };
      }
      let w = box.width * zoom;
      let h = box.height * zoom;
      let left = x + (frame.x + box.x) * zoom;
      let top = y + (frame.y + box.y) * zoom;
      if (r.kind === "pad" && (r.side === "top" || r.side === "bottom") && h < MIN_HIT) {
        top -= (MIN_HIT - h) / 2;
        h = MIN_HIT;
      }
      if (r.kind === "pad" && (r.side === "left" || r.side === "right") && w < MIN_HIT) {
        left -= (MIN_HIT - w) / 2;
        w = MIN_HIT;
      }
      n.style.transform = `translate(${left}px, ${top}px)`;
      n.style.width = `${w}px`;
      n.style.height = `${h}px`;
      if (r.kind === "pad" && r.px === 0 && !dragged) n.dataset.zero = "";
      else delete n.dataset.zero;
    }
    const lab = el.querySelector<HTMLElement>("[data-testid=editor-spacing-label]");
    if (lab)
      lab.style.transform = `translate(${x + (frame.x + sel.box.x + sel.box.width / 2) * zoom}px, ${y + (frame.y + sel.box.y) * zoom - 28}px) translateX(-50%)`;
  };
  useLayoutEffect(() => {
    let raf = 0;
    draw();
    const off = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera && !raf) raf = requestAnimationFrame(() => ((raf = 0), draw()));
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  });

  const preview = (changes: { prop: string; value: string }[]) =>
    sel && bridge.current?.post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...targetOf(sel), changes });
  const discard = () => bridge.current?.post({ type: "inspa:discard-preview", version: PROTOCOL_VERSION });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setLabel(null);
      discard();
      draw();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!sel || !frame || !write || !container) return null;

  const down = (region: SpacingRegion) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    markHandled(e.nativeEvent);
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { region, x: e.clientX, y: e.clientY, zoom: view.getState().camera.zoom, pointer: e.pointerId };
    e.currentTarget.dataset.drag = "";
    setLabel(spaceLabel(snapSpace(region.px, scale, true)));
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const r = d.region;
    const dx = (e.clientX - d.x) / d.zoom;
    const dy = (e.clientY - d.y) / d.zoom;
    const delta = r.side === "top" ? dy : r.side === "bottom" ? -dy : r.side === "left" ? dx : r.side === "right" ? -dx : r.axis === "y" ? dy : dx;
    d.value = snapSpace(r.px + delta, scale, e.shiftKey);
    setLabel(spaceLabel(d.value));
    preview(
      r.kind === "pad" ? [{ prop: `padding-${r.side}`, value: `${d.value.px}px` }] : [{ prop: "gap", value: gapValue(styles!, r.axis!, `${d.value.px}px`) }],
    );
    draw();
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    delete e.currentTarget.dataset.drag;
    setLabel(null);
    const s = styles!;
    if (!d.value || d.value.px === d.region.px) return (discard(), draw());
    const next = d.value.token ? { token: d.value.token } : { raw: `${d.value.px}px` };
    const css = d.value.token ? `var(${d.value.token.name})` : `${d.value.px}px`;
    const change =
      d.region.kind === "pad"
        ? tailwind
          ? tailwindSides(s, "padding", d.region.side!, next)
          : (({ prop, value, from }) => ({ prop, value, from }))(sideChange(s, "padding", d.region.side!, next, tokens))
        : { prop: "gap", value: gapValue(s, d.region.axis!, css), from: s.gap ?? "0px" };
    void write({
      src: sel.src,
      changes: [change],
      name: sel.name,
      isComponent: sel.isComponent,
      ...(sel.usage ? { usage: sel.usage, callSite: true } : {}),
      width: frame.w,
      ...(frame.route ? { route: frame.route } : {}),
    }).then(
      (ok) => (ok === false ? discard() : void setTimeout(() => setTick((n) => n + 1), 700)),
      () => discard(),
    );
    draw();
  };

  return (
    <div ref={layer} className="ed-spacing" data-testid="editor-spacing">
      {list.map((r) => (
        <span
          key={r.key}
          className={`${r.kind === "pad" ? "k-pad" : "k-gap"} ed-spacing-h ed-ov-at`}
          data-testid="editor-spacing-handle"
          data-key={r.key}
          data-kind={r.kind}
          data-side={r.side ?? r.axis}
          style={{ cursor: r.side === "left" || r.side === "right" || r.axis === "x" ? "ew-resize" : "ns-resize" }}
          // Marked in the capture phase, before the canvas's own press (a marquee that clears the selection) sees it.
          onPointerDownCapture={(e) => e.button === 0 && markHandled(e.nativeEvent)}
          onPointerDown={down(r)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
      ))}
      {label && (
        <span className="k-measure ed-spacing-label ed-ov-at" data-testid="editor-spacing-label">
          {label}
        </span>
      )}
    </div>
  );
}

/**
 * Like-this rings (master doc › V3-07 Inspector MO-INS-5; V3-03 Selection › Like-this rings): while the inspector's
 * Applies to is Like this, every element written where the selection is (its frame, its source and its call site) gets
 * a thin ring: 1 px blue at 50 % with a 5 % fill. Each ring pulses once as it arrives (scale 1.15 → 1, opacity 0 → 1,
 * on the soft spring), staggered 30 ms by its distance from the selection, then holds. Switching the scope again
 * cancels the pulse and starts the new scope's; reduced motion draws the rings with no pulse.
 *
 * The rings are placed outside React on the cached box tree (`treeOf`) and the camera, once per animation frame at
 * most, like every overlay mark (docs/polish.md). V3-03's ⌘⇧A rings (MO-SEL-5) can draw through this component too.
 */
import "./likeRings.css";
import { useContext, useEffect, useRef } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { InspectorContext, type InspectorState } from "../inspector/store.js";
import { useDoc, useViewApi } from "../stores.js";
import type { BoxTree } from "./hit.js";
import { OverlayContext } from "./selection.js";

/** MO-INS-5: 30 ms apart, nearest first. */
const STAGGER_MS = 30;
/** V3-03: up to 40 drawn. */
const MAX_RINGS = 40;
/** How long to wait for the frame's boxes before giving up on the rings. */
const WAIT_MS = 4000;

const NO_INSPECTOR = createStore<Pick<InspectorState, "like">>(() => ({ like: null }));

export function LikeRings({ treeOf }: { treeOf: (frameId: string) => BoxTree | undefined }) {
  const inspector = useContext(InspectorContext);
  const like = useStore((inspector ?? NO_INSPECTOR) as typeof NO_INSPECTOR, (s) => s.like);
  const overlay = useContext(OverlayContext);
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    el.replaceChildren();
    if (!like) return;
    let raf = 0;
    let rings: { node: HTMLElement; box: { x: number; y: number; width: number; height: number } }[] = [];
    const started = performance.now();
    const build = (): boolean => {
      const tree = treeOf(like.frameId);
      if (!tree?.nodes.length) return false;
      const hits = tree.nodes.filter((n) => n.box.src === like.src && (n.box.usage ?? "") === (like.usage ?? "")).slice(0, MAX_RINGS);
      if (!hits.length) return false;
      const sel = overlay?.getState().selection[0];
      const cx = sel ? sel.box.x + sel.box.width / 2 : 0;
      const cy = sel ? sel.box.y + sel.box.height / 2 : 0;
      const dist = (b: { x: number; y: number; width: number; height: number }) => Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
      const order = [...hits].sort((a, b) => dist(a.box) - dist(b.box));
      const reduced = view.getState().reducedMotion;
      rings = hits.map((n) => {
        const node = document.createElement("div");
        node.className = "ed-like ed-ov-at";
        node.dataset.like = "";
        if (!reduced) {
          node.classList.add("ed-like--pulse");
          node.style.animationDelay = `${Math.min(order.indexOf(n), 5) * STAGGER_MS}ms`;
        }
        el.appendChild(node);
        return { node, box: n.box };
      });
      return true;
    };
    const draw = () => {
      raf = 0;
      if (!rings.length && !build()) {
        if (performance.now() - started < WAIT_MS) raf = requestAnimationFrame(draw);
        return;
      }
      const f = framesRef.current.find((x) => x.id === like.frameId);
      if (!f) return;
      const { x, y, zoom } = view.getState().camera;
      for (const r of rings) {
        r.node.style.transform = `translate(${x + (f.x + r.box.x) * zoom}px, ${y + (f.y + r.box.y) * zoom}px)`;
        r.node.style.width = `${r.box.width * zoom}px`;
        r.node.style.height = `${r.box.height * zoom}px`;
      }
    };
    const request = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    request();
    // The rings follow the camera in the same frame (they live in screen space, like the selection ring).
    const off = view.subscribe((s, prev) => {
      if (s.camera !== prev.camera) request();
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
      el.replaceChildren();
    };
  }, [like, treeOf, overlay, view]);

  return <div ref={layer} className="ed-likes" data-testid="editor-like-rings" />;
}

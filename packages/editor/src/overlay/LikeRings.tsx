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
import { elementKey, OverlayContext, type ElementRef, type OverlayState } from "./selection.js";

/** MO-SEL-5: 24 ms apart, nearest first (6 in sequence then together). */
const STAGGER_MS = 24;
/** V3-03: up to 40 drawn. */
const MAX_RINGS = 40;
/** How long to wait for the frame's boxes before giving up on the rings. */
const WAIT_MS = 4000;
/** Reverse exit bloom duration before clearing DOM nodes. */
const EXIT_MS = 120;

const NO_INSPECTOR = createStore<Pick<InspectorState, "like">>(() => ({ like: null }));
const NO_OVERLAY = createStore<Pick<OverlayState, "likeAll" | "selection">>(() => ({ likeAll: null, selection: [] }));

export interface MarqueePreview {
  frameId: string;
  boxes: readonly { key: string; box: { x: number; y: number; width: number; height: number } }[];
}

export function LikeRings({ treeOf, marquee }: { treeOf: (frameId: string) => BoxTree | undefined; marquee?: MarqueePreview | null }) {
  const inspector = useContext(InspectorContext);
  const inspLike = useStore((inspector ?? NO_INSPECTOR) as typeof NO_INSPECTOR, (s) => s.like);
  const overlay = useContext(OverlayContext);
  const ovLike = useStore((overlay ?? NO_OVERLAY) as typeof NO_OVERLAY, (s) => s.likeAll);
  const selLen = useStore((overlay ?? NO_OVERLAY) as typeof NO_OVERLAY, (s) => s.selection.length);
  const like = ovLike ?? inspLike;
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const layer = useRef<HTMLDivElement>(null);
  const marqLayer = useRef<HTMLDivElement>(null);
  const hadLikeRef = useRef(false);

  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    let raf = 0;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    const reduced = view.getState().reducedMotion;

    if (!like) {
      // MO-SEL-5 Interrupted ("Just this one"): reverse bloom exit when selection remains; instant when clearing all.
      if (hadLikeRef.current && selLen > 0 && !reduced && el.children.length > 0) {
        hadLikeRef.current = false;
        for (const c of Array.from(el.children)) {
          c.classList.remove("ed-like--pulse", "ed-like--fade");
          c.classList.add("ed-like--exit");
        }
        exitTimer = setTimeout(() => el.replaceChildren(), EXIT_MS);
        return () => clearTimeout(exitTimer);
      }
      hadLikeRef.current = false;
      el.replaceChildren();
      return;
    }

    hadLikeRef.current = true;
    el.replaceChildren();
    let rings: { node: HTMLElement; box: { x: number; y: number; width: number; height: number } }[] = [];
    const started = performance.now();
    const build = (): boolean => {
      const tree = treeOf(like.frameId);
      if (!tree?.nodes.length) return false;
      const hits = tree.nodes.filter((n) => n.box.src === like.src && (n.box.usage ?? "") === (like.usage ?? "")).slice(0, MAX_RINGS);
      if (!hits.length) return false;
      const sel: ElementRef | undefined = overlay?.getState().selection[0];
      const cx = sel ? sel.box.x + sel.box.width / 2 : 0;
      const cy = sel ? sel.box.y + sel.box.height / 2 : 0;
      const dist = (b: { x: number; y: number; width: number; height: number }) => Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
      const order = [...hits].sort((a, b) => dist(a.box) - dist(b.box));
      const isReduced = view.getState().reducedMotion;
      rings = hits.map((n) => {
        const node = document.createElement("div");
        node.className = "ed-like ed-ov-at";
        node.dataset.like = "";
        if (isReduced) {
          node.classList.add("ed-like--fade");
        } else {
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
      if (exitTimer) clearTimeout(exitTimer);
    };
  }, [like, selLen, treeOf, overlay, view]);

  // MO-SEL-10: live marquee highlight rings (80 ms opacity fade in/out; reduced motion shows rings on release only).
  useEffect(() => {
    const el = marqLayer.current;
    if (!el) return;
    if (!marquee || !marquee.boxes.length || view.getState().reducedMotion) {
      el.replaceChildren();
      return;
    }
    const f = framesRef.current.find((x) => x.id === marquee.frameId);
    if (!f) return;
    const { x, y, zoom } = view.getState().camera;
    const nextKeys = new Set(marquee.boxes.map((b) => b.key));
    const existing = new Map<string, HTMLElement>();
    for (const c of Array.from(el.children) as HTMLElement[]) {
      const k = c.dataset.marqKey ?? "";
      if (!nextKeys.has(k)) {
        delete c.dataset.lit;
        setTimeout(() => {
          if (!c.dataset.lit) c.remove();
        }, 90);
      } else {
        existing.set(k, c);
      }
    }
    for (const item of marquee.boxes) {
      let node = existing.get(item.key);
      if (!node) {
        node = document.createElement("div");
        node.className = "ed-like ed-like--marq ed-ov-at";
        node.dataset.marqKey = item.key;
        node.dataset.marqueeLike = "";
        el.appendChild(node);
        requestAnimationFrame(() => {
          if (node) node.dataset.lit = "";
        });
      } else {
        node.dataset.lit = "";
      }
      node.style.transform = `translate(${x + (f.x + item.box.x) * zoom}px, ${y + (f.y + item.box.y) * zoom}px)`;
      node.style.width = `${item.box.width * zoom}px`;
      node.style.height = `${item.box.height * zoom}px`;
    }
  }, [marquee, view]);

  return (
    <>
      <div ref={layer} className="ed-likes" data-testid="editor-like-rings" />
      <div ref={marqLayer} className="ed-likes" data-testid="editor-marquee-rings" />
    </>
  );
}
export { elementKey };

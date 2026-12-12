/**
 * The selection bar (master doc › E16 Draw, DR-12 "Click a component: a bar that follows it"): a dark pill 8 px above the
 * selection, at screen size at any zoom, with the quick styling for the kind of layer picked. It is a shortcut to what the
 * inspector writes: a live element's edits go through the host's `writeStyle` (the inspector's own write), a drawn
 * layer's through scene ops. Prompting stays in the composer (the selection rides there as a chip), so the bar has no Ask.
 *
 * Placed from the camera on requestAnimationFrame with transform only (docs/polish.md), hidden while a pointer is down on
 * the canvas (a drag, a resize, a stroke) or while text is typed, back 150 ms after; hidden under 15% zoom.
 *
 * Keys: ⇧↑ selects the parent (a drawn layer's frame, or a live element's parent in the frame's box tree: the same walk
 * as ⇧↵); ⌥Tab moves into the bar; inside it Tab, ⇧Tab and the arrows walk the controls (one tab stop), Esc leaves it and a
 * second Esc is the canvas's own (it clears the selection).
 */
import { commentTargetOf } from "../people/target.js";
import { compose } from "../composer/compose.js";
import "@inspa/kit/menu.css";
import "./selection-bar.css";
import { liquid } from "@inspa/kit/motion";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Layer, Scene, SceneOp, ValueRef } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { tokensOf } from "../inspector/designModel.js";
import type { Token } from "../inspector/fieldModel.js";
import { isTextField } from "../keys.js";
import { announce } from "../regions.js";
import { tip } from "../surfaces/tips.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { headerLaneOnScreen } from "../frames/header.js";
import { CANVAS_ORIGIN, canvasScene } from "../scene/canvasScene.js";
import { absOrigin, newLayerId } from "../scene/draw.js";
import { applyOp, readScene } from "../scene/yscene.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import type { DrawnRef } from "../view.js";
import type { OverlayCommands } from "../overlay/commands.js";
import { isLocked } from "../overlay/locks.js";
import { MakeThisButton, useMakeThisCommand } from "../drafts/MakeThisButton.js";
import { sharedName, useOverlay, type ElementRef, type OverlayStore } from "../overlay/selection.js";
import {
  ALIGN_MANY,
  FALLBACK_TYPE_STYLES,
  type AlignId,
  type BarKind,
  type ControlId,
  alignBoxes,
  linkError,
  textControl,
  boundsOf,
  controlsFor,
  isParentKey,
  kindOfElement,
  kindOfLayer,
  parentLabel,
  placeBar,
  tabFrom,
  tagPlacement,
  RETURN_MS,
  type Rect,
} from "./barModel.js";

export interface SelectionBarProps {
  store: OverlayStore;
  frames: readonly Frame[];
  commands: OverlayCommands;
  locks: readonly string[];
  /** The element's parent in its frame's box tree (confined to an entered component), null at the top. */
  parentOf: (e: ElementRef) => ElementRef | null;
  /** The overlay's own Duplicate and Delete (⌘D, Delete): written to the code with no agent. */
  structure: (op: "duplicate" | "delete") => void;
  /** Text is being typed into the selected element. */
  typing: boolean;
  /** The canvas root: the bar is placed inside it. */
  root: () => HTMLElement | null | undefined;
  /** Visible matching elements for "Like this · n" and docking under the lowest like-ring. */
  likeMatches?: readonly ElementRef[];
  /** The one like-this count (#1191): every instance on the screen a Like this edit changes, the selection included. Defaults to `likeMatches.length`. */
  likeCount?: number;
  /** Shared ring lifecycle state (entering | open | closing). */
  ringState?: "entering" | "open" | "closing";
  /** Commits live inline text editing when Done is pressed. */
  onDoneText?: () => void;
}

/** One pickable value: a project token first, else a raw one. */
interface Choice {
  id: string;
  label: string;
  /** Its colour, for a swatch. */
  swatch?: string;
  token?: string;
  /** The raw value when it is not a token. */
  value?: string;
}

const COMING = "Coming in the new editor";
const ref = (c: Choice): ValueRef => (c.token ? { token: c.token } : { value: c.value ?? "" });
const css = (c: Choice): string => (c.token ? (c.token.startsWith("--") ? `var(${c.token})` : c.token) : (c.value ?? ""));
const tokenChoice = (t: Token): Choice => ({ id: t.name, label: t.name.replace(/^--/, ""), swatch: t.value, token: t.name });
const rawChoices = (xs: readonly (string | [string, string])[]): Choice[] =>
  xs.map((x) => (typeof x === "string" ? { id: x, label: x, value: x } : { id: x[1], label: x[0], value: x[1] }));

/** The drawn layer as the composer's chip names it. */
const drawnRef = (l: Layer): DrawnRef => ({
  id: l.id,
  name: l.name || l.kind,
  kind: l.kind,
  box: { x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h },
  ...("text" in l && l.text ? { text: l.text } : {}),
});

/** What the bar is on, whichever of the two selections it is. */
interface Target {
  source: "scene" | "live";
  kind: BarKind;
  count: number;
  name: string;
  /** The first layer or element's kind word, for the style readout. */
  detail: string;
  layers: Layer[];
  els: readonly ElementRef[];
  parentName: string | null;
  locked: boolean;
}

/** Where the target is, in the screen px of the canvas root. */
function anchorOf(
  t: Target,
  scene: Scene,
  frames: readonly Frame[],
  cam: { x: number; y: number; zoom: number },
  allLikeBoxes?: readonly ElementRef[],
): Rect | null {
  const boxes: Rect[] = [];
  if (t.source === "scene")
    for (const l of t.layers) {
      const o = absOrigin(scene, l.id);
      boxes.push({ x: o.x, y: o.y, w: l.box.w, h: l.box.h });
    }
  else
    for (const e of allLikeBoxes && allLikeBoxes.length > 1 ? allLikeBoxes : t.els) {
      const f = frames.find((x) => x.id === e.frameId);
      if (f) boxes.push({ x: f.x + e.box.x, y: f.y + e.box.y, w: e.box.width, h: e.box.height });
    }
  if (!boxes.length) return null;
  const b = boundsOf(boxes);
  return { x: cam.x + b.x * cam.zoom, y: cam.y + b.y * cam.zoom, w: b.w * cam.zoom, h: b.h * cam.zoom };
}

export function SelectionBar(props: SelectionBarProps) {
  const { store, frames, commands, locks, parentOf, structure, typing, root, likeMatches = [], likeCount, ringState, onDoneText } = props;
  const view = useViewApi();
  const editorCommands = useCommands();
  const drawSel = useView((s) => s.drawSelection);
  const tool = useView((s) => s.draw);
  const reduced = useView((s) => s.reducedMotion);
  const selection = useOverlay((s) => s.selection);
  const likeAll = useOverlay((s) => s.likeAll);
  const interact = useOverlay((s) => s.interact);
  const { doc } = canvasScene();
  const [scene, setScene] = useState(() => readScene(doc));
  useEffect(() => {
    const sync = () => setScene(readScene(doc));
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc]);
  const drawIds = useMemo(() => drawSel.map((r) => r.id), [drawSel]);
  useMakeThisCommand(scene, drawIds, frames);
  const [tokens, setTokens] = useState<readonly Token[]>([]);
  useEffect(() => {
    let live = true;
    editorCommands.getTokens?.().then(
      (ts) => live && setTokens(ts),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [editorCommands]);

  const target = useMemo<Target | null>(() => {
    if (drawSel.length) {
      const layers = drawSel.flatMap((r) => (scene.layers[r.id] ? [scene.layers[r.id]!] : []));
      if (!layers.length) return null;
      const l = layers[0]!;
      const parent = layers.length === 1 && l.parent ? scene.layers[l.parent] : undefined;
      return {
        source: "scene",
        kind: kindOfLayer(l, layers.length),
        count: layers.length,
        name: l.name || l.kind,
        detail: l.kind === "component" ? l.component : l.kind,
        layers,
        els: [],
        parentName: parent ? parent.name || parent.kind : null,
        locked: layers.every((x) => x.locked),
      };
    }
    if (selection.length && !interact) {
      const e = selection[0]!;
      const parent = selection.length === 1 ? parentOf(e) : null;
      const key = commands.lockKeyOf;
      return {
        source: "live",
        kind: kindOfElement(e, selection.length),
        count: selection.length,
        name: e.name,
        detail: e.name,
        layers: [],
        els: selection,
        parentName: parent ? parent.name : null,
        locked: selection.every((x) => isLocked(locks, x.src, key)),
      };
    }
    return null;
  }, [drawSel, scene, selection, interact, parentOf, locks, commands.lockKeyOf]);

  // Hidden while a pointer is down on the canvas (a drag, a resize, a stroke) and 150 ms after; while a drawing tool is in
  // hand; while drawn text is typed into the item; and under 15% zoom (placement). Inline live-text editing keeps
  // the bar visible as Text controls (V3-03 MO-SEL-9).
  const bar = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const lastTargetRef = useRef<Target | null>(null);
  if (target) lastTargetRef.current = target;
  const activeTarget = target ?? (ringState === "closing" ? lastTargetRef.current : null);
  const targetRef = useRef(activeTarget);
  targetRef.current = activeTarget;
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const likeAllRef = useRef(likeAll);
  likeAllRef.current = likeAll;
  const likeMatchesRef = useRef(likeMatches);
  likeMatchesRef.current = likeMatches;
  const schedule = useRef<() => void>(() => {});
  const [typingScene, setTypingScene] = useState(false);
  // MO-SEL-9: toggling inline text editing swaps the bar's controls. No FLIP on the bar: its glide owns the transform
  // (a Web Animation over it would drop it at the origin) and a scale would stretch its text; the controls just swap.
  useEffect(() => {
    const el = root();
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const set = (on: boolean) => {
      for (const n of [bar.current, tag.current]) if (n) n.toggleAttribute("data-suppressed", on);
    };
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (e.button !== 0 || !t || bar.current?.contains(t) || !el.contains(t)) return;
      clearTimeout(timer);
      set(true);
    };
    const up = () => {
      clearTimeout(timer);
      timer = setTimeout(() => set(false), RETURN_MS);
    };
    // The drawn text and notes are typed in a field of the draw layer.
    const focus = (e: FocusEvent) => {
      const t = e.target as Element | null;
      setTypingScene(e.type === "focusin" && !!t && isTextField(t) && !!t.closest(".ed-draw"));
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", focus);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", focus);
    };
  }, [root]);

  const hidden = !activeTarget || typingScene || tool !== null;
  const barHidden = useRef(hidden);
  barHidden.current = hidden;
  useEffect(() => setLinkOpen(false), [activeTarget?.layers[0]?.id]);
  useEffect(() => {
    let raf = 0;
    let lastCam = view.getState().camera;
    let lastKey: string | null = null;
    let lastBelow: boolean | null = null;
    let camTimer: ReturnType<typeof setTimeout> | undefined;
    let flipTimer: ReturnType<typeof setTimeout> | undefined;
    const placeBarAt = (b: HTMLElement, x: number, y: number, animate: boolean, isReduced: boolean) => {
      // Translate only: the bar's width changes with its controls and kind, so the glide never scales it (a size cached
      // on the first call would stretch the bar, and its text, when the controls change or it is clicked).
      const to = { left: Math.round(x), top: Math.round(y), width: 0, height: 0 };
      if (!animate || isReduced) {
        void liquid.glide(b, to, { reduce: true, offset: true });
      } else {
        void liquid.glide(b, to, { spring: "snap", reduce: false, offset: true });
      }
    };
    const draw = () => {
      raf = 0;
      const b = bar.current;
      const t = targetRef.current;
      const rootEl = root();
      if (!b || !t || !rootEl) return;
      const cam = view.getState().camera;
      const camMoved = cam !== lastCam;
      lastCam = cam;
      const isReduced = view.getState().reducedMotion;
      if (camMoved && !isReduced && lastKey !== null) {
        b.dataset.camMoving = "";
        clearTimeout(camTimer);
        camTimer = setTimeout(() => {
          if (bar.current) delete bar.current.dataset.camMoving;
        }, 80);
      }
      const curLikeAll = likeAllRef.current;
      const a = anchorOf(t, sceneRef.current, framesRef.current, cam, curLikeAll ? likeMatchesRef.current : undefined);
      if (!a) return void (b.hidden = true);
      // V3-02 / V3-03: below the selection inside the safe area, clamped to its frame, never on the frame's header lane.
      const W = rootEl.clientWidth;
      const H = rootEl.clientHeight;
      const canvas = rootEl.closest<HTMLElement>(".ed-canvas") ?? rootEl.querySelector<HTMLElement>(".ed-canvas") ?? rootEl;
      const s = canvasSafeArea(canvas);
      const f = t.source === "live" ? framesRef.current.find((x) => x.id === t.els[0]?.frameId) : undefined;
      const frame = f ? { x: cam.x + f.x * cam.zoom, y: cam.y + f.y * cam.zoom, w: f.w * cam.zoom, h: f.h * cam.zoom } : undefined;
      const p = placeBar(a, { w: b.offsetWidth, h: b.offsetHeight }, { w: W, h: H }, cam.zoom, {
        safe: { top: s.top, left: s.left, right: W - s.right, bottom: H - s.bottom },
        ...(frame && f ? { frame, header: headerLaneOnScreen(f, cam) } : {}),
        // #1793: a drawn mark's bar keeps off every frame's name strip too.
        ...(t.source === "scene" ? { headers: framesRef.current.map((x) => headerLaneOnScreen(x, cam)) } : {}),
      });
      b.hidden = !p.visible;
      // #1793: where the bar lands, for the overlay's tab to keep off it without reading layout every frame.
      b.dataset.rect = `${Math.round(p.x)},${Math.round(p.y)},${b.offsetWidth},${b.offsetHeight}`;
      const key =
        t.source === "live"
          ? `${t.els.map((e) => `${e.frameId}|${e.src}|${e.nth}`).join(";")}|${curLikeAll ? "like" : "one"}`
          : `s:${t.layers.map((l) => l.id).join(";")}`;
      const follows = lastKey !== null && key !== lastKey;
      lastKey = key;
      const flipped = lastBelow !== null && p.below !== lastBelow;
      lastBelow = p.below;

      clearTimeout(flipTimer);
      if (flipped && !isReduced && !camMoved) {
        // MO-SEL-6: fade out 80ms, move, fade in 140ms on the other side with translateY(+-4px -> 0).
        const animOut = b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, easing: "linear" });
        flipTimer = setTimeout(() => {
          animOut.cancel();
          placeBarAt(b, p.x, p.y, false, isReduced);
          b.animate(
            [
              { opacity: 0, translate: `0 ${p.below ? -4 : 4}px` },
              { opacity: 1, translate: "0 0" },
            ],
            { duration: 140, easing: "ease-out" },
          );
        }, 80);
      } else {
        placeBarAt(b, p.x, p.y, follows && !camMoved, isReduced);
      }
      if (p.below) b.dataset.below = "";
      else delete b.dataset.below;
      // V3-03 DOM contract: which side of the selection the bar is on.
      b.dataset.side = p.below ? "below" : "above";
      const n = tag.current;
      if (n) {
        n.hidden = !p.visible || t.source !== "scene";
        const q = tagPlacement(a, { h: n.offsetHeight || 18 }, frame?.y);
        n.style.transform = `translate(${Math.round(q.x)}px, ${Math.round(q.y)}px)`;
        if (q.inside) n.dataset.inside = "";
        else delete n.dataset.inside;
      }
    };
    const request = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    schedule.current = request;
    request();
    const off = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera) request();
    });
    const offStore = store.subscribe(request);
    window.addEventListener("resize", request);
    return () => {
      off();
      offStore();
      window.removeEventListener("resize", request);
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(camTimer);
      clearTimeout(flipTimer);
      schedule.current = () => {};
    };
  }, [view, store, root]);
  // Placed again whenever what it is on, or what it holds, changes (its width changes with the controls).
  useEffect(() => schedule.current(), [activeTarget, hidden, tokens, likeAll, likeMatches, typing]);

  // ---- writes ----------------------------------------------------------------------------------------------------
  const run = useCallback((ops: SceneOp[]) => doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN), [doc]);
  const patchStyle = (l: Layer, p: Record<string, unknown>): SceneOp => ({ op: "update", id: l.id, patch: { style: { ...l.style, ...p } } });
  type TextLayer = Extract<Layer, { kind: "text" }>;
  /** One undo step: a style flag on, or (off) removed from the layer, so an untouched layer stays as it was. */
  const setText = (l: TextLayer, patch: Partial<TextLayer>, unset: (keyof TextLayer)[] = []) =>
    run([{ op: "update", id: l.id, patch, ...(unset.length ? { unset } : {}) }]);
  const toggleText = (l: TextLayer, k: "bold" | "italic" | "underline") => (l[k] ? setText(l, {}, [k]) : setText(l, { [k]: true }));
  const [linkOpen, setLinkOpen] = useState(false);
  // The ⌘B/⌘I/⌘U/⌘K keys: the same toggles as the buttons, on a single drawn text layer.
  const keyAct = useRef<(k: "bold" | "italic" | "underline" | "link") => boolean>(() => false);
  keyAct.current = (k) => {
    const l = targetRef.current?.layers[0];
    if (targetRef.current?.source !== "scene" || targetRef.current.count !== 1 || l?.kind !== "text") return false;
    if (k === "link") return !barHidden.current && (setLinkOpen((o) => !o), true);
    toggleText(l, k);
    return true;
  };
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = (text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2500);
  };
  /** A live element's edit: the inspector's own write (`writeStyle`), one call per source written. */
  const writeLive = async (prop: string, value: string, token?: string) => {
    const t = targetRef.current;
    if (!t || t.source !== "live" || !editorCommands.writeStyle) return say(COMING);
    const seen = new Set<string>();
    for (const e of t.els) {
      if (seen.has(e.src)) continue;
      seen.add(e.src);
      const route = framesRef.current.find((f) => f.id === e.frameId)?.route;
      try {
        const ok = await editorCommands.writeStyle({
          src: e.src,
          changes: [{ prop, value, from: "", ...(token ? { token } : {}) }],
          name: e.name,
          isComponent: e.isComponent,
          ...(e.usage ? { usage: e.usage } : {}),
          ...(route ? { route } : {}),
        });
        if (ok === false) return say(`Couldn't write ${prop}`);
      } catch {
        return say(`Couldn't write ${prop}`);
      }
    }
  };
  /** `live` is the CSS property a live element takes; `scene` writes the drawn layer. */
  const set = (live: string, scene: (l: Layer, c: Choice) => SceneOp | null) => (c: Choice) => {
    const t = targetRef.current;
    if (!t) return;
    if (t.source === "live") void writeLive(live, css(c), c.token);
    else run(t.layers.flatMap((l) => (scene(l, c) ? [scene(l, c)!] : [])));
  };
  const selectLayers = (ids: string[]) => {
    const s = readScene(doc);
    view.getState().setDrawSelection(ids.flatMap((id) => (s.layers[id] ? [drawnRef(s.layers[id]!)] : [])));
  };
  const selectParent = useCallback(() => {
    const t = targetRef.current;
    if (!t || t.count !== 1 || !t.parentName) return;
    if (t.source === "scene") {
      const p = t.layers[0]!.parent;
      if (p) selectLayers([p]);
    } else {
      const up = parentOf(t.els[0]!);
      if (up) store.getState().select(up);
    }
  }, [parentOf, store]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !targetRef.current) return;
      const inBar = !!bar.current?.contains(e.target as Node);
      if (e.altKey && e.key === "Tab" && !e.metaKey && !e.ctrlKey) {
        const first = bar.current?.querySelector<HTMLElement>("[data-ctl]");
        if (first && !bar.current?.hidden) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
      const k = mod ? ({ b: "bold", i: "italic", u: "underline", k: "link" } as const)[e.key.toLowerCase() as "b"] : undefined;
      // Not while typing in a field, except the inline text editor of the layer itself (⌘K needs the visible bar).
      if (k && (!isTextField(e.target) || (e.target as Element).closest(".ed-dc-edit")) && keyAct.current(k)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === "Escape" && inBar && !bar.current?.querySelector("[role=menu],[data-pop]")) {
        // Esc leaves the bar for the canvas; the second Esc is the canvas's own. Ahead of the canvas's capture listener.
        e.preventDefault();
        e.stopPropagation();
        (document.activeElement as HTMLElement | null)?.blur?.();
        const r = root();
        if (r && !r.hasAttribute("tabindex")) r.tabIndex = -1;
        r?.focus({ preventScroll: true });
        return;
      }
      if (!isParentKey(e) || (!inBar && isTextField(e.target))) return;
      if (!inBar && (e.target as Element | null)?.closest?.(".ed-isl, .ed-pop, .ed-rail, [role=dialog]")) return;
      e.preventDefault();
      selectParent();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selectParent, root]);

  // ---- the controls ----------------------------------------------------------------------------------------------
  const colours = useMemo(() => {
    const ts = tokensOf("colour", tokens).map(tokenChoice);
    return ts.length
      ? ts
      : rawChoices([
          ["Ink", "var(--ink)"],
          ["Blue", "var(--sel)"],
          ["Fill", "var(--fill)"],
          ["Paper", "var(--paper)"],
        ]);
  }, [tokens]);
  const radii = useMemo(() => {
    const ts = tokens.filter((t) => /radius|rounded|(^|-)r-\d/i.test(t.name)).map(tokenChoice);
    return ts.length
      ? ts
      : rawChoices([
          ["Square", "0px"],
          ["4", "4px"],
          ["8", "8px"],
          ["12", "12px"],
          ["Full", "999px"],
        ]);
  }, [tokens]);
  const spaces = useMemo(() => {
    const ts = tokensOf("space", tokens).map(tokenChoice);
    return ts.length ? ts : rawChoices(["0px", "8px", "12px", "16px", "24px"]);
  }, [tokens]);
  const typeStyles = useMemo(() => {
    const ts = tokens.filter(
      (t) => /type|font|text-(xs|sm|base|lg|xl)|heading|body|label|caption/i.test(`${t.group ?? ""} ${t.name}`) && !/colou?r/i.test(t.name),
    );
    return ts.length ? ts.map(tokenChoice) : rawChoices([...FALLBACK_TYPE_STYLES]).map((c) => ({ ...c, token: c.label, value: undefined }));
  }, [tokens]);

  if (!activeTarget) return null;
  const t = activeTarget;
  const first = t.layers[0];
  const rect = first?.kind === "rect";
  const liveMatches = t.source === "live" && t.els.length === 1 ? (likeCount ?? likeMatches.length) : 0;
  const allLike = !!likeAll && t.source === "live" && t.els.length === 1;
  const ids = controlsFor(t.kind, {
    hasParent: t.count === 1 && !!t.parentName,
    rectangle: rect,
    matches: liveMatches,
    allLike,
    editingText: typing,
  });
  const scn = t.source === "scene";
  const sameParent = new Set(t.layers.map((l) => l.parent)).size === 1;
  const tl = scn && first?.kind === "text" ? first : undefined;
  const pickerLabel = (c: ControlId): string =>
    ({
      style: "Type style",
      textColor: "Text colour",
      fill: "Fill",
      stroke: "Stroke",
      weight: "Stroke weight",
      radius: "Radius",
      padding: "Padding",
      layout: "Layout",
      align: "Align text",
    })[c as string] ?? c;
  const cur = (c: Choice[], v: ValueRef | undefined) => (v ? c.find((x) => ("token" in v ? x.token === v.token : x.value === v.value)) : undefined);

  const control = (id: ControlId): ReactNode => {
    const live = t.source === "live";
    const can = live ? !!editorCommands.writeStyle : true;
    switch (id) {
      case "likeThis":
        return (
          <button
            type="button"
            className="ed-sbar-btn ed-sbar-like"
            data-ctl
            data-testid="editor-selbar-like"
            title="All like this  ⌘⇧A"
            onClick={() => {
              const e = t.els[0];
              if (!e) return;
              store.getState().setLikeAll({
                frameId: e.frameId,
                src: e.src,
                ...(e.usage ? { usage: e.usage } : {}),
                count: liveMatches,
              });
            }}
          >
            {`Like this · ${liveMatches > 40 ? "40+" : liveMatches}`}
          </button>
        );
      case "likeCount":
        return (
          <span className="ed-sbar-count" data-testid="editor-selbar-like-count">
            {`${likeAll?.count ?? liveMatches} ${t.name}`}
          </span>
        );
      case "justThisOne":
        return (
          <button type="button" className="ed-sbar-btn" data-ctl data-testid="editor-selbar-just-one" onClick={() => store.getState().setLikeAll(null)}>
            Just this one
          </button>
        );
      case "count":
        return <span className="ed-sbar-count" data-ctl>{`${t.count} ${scn ? "layers" : "elements"}`}</span>;
      case "style": {
        if (t.kind === "text" || typing) {
          const ts = first && first.kind === "text" ? cur(typeStyles, first.typeStyle) : undefined;
          return (
            <Pick
              id={id}
              label={pickerLabel(id)}
              text={ts?.label ?? "Body"}
              options={typeStyles}
              disabled={live ? !can : first?.kind !== "text"}
              onPick={set("font-size", (l, c) => (l.kind === "text" ? { op: "update", id: l.id, patch: { typeStyle: ref(c) } } : null))}
            />
          );
        }
        return null;
      }
      case "parent":
        return (
          <button
            type="button"
            className="ed-sbar-btn ed-sbar-parent"
            data-ctl
            data-testid="editor-selbar-parent"
            aria-label={`Select parent, ${t.parentName}`}
            title="Select parent  ⇧↑"
            onClick={selectParent}
          >
            <span>{parentLabel(t.parentName ?? "")}</span>
          </button>
        );
      case "textColor":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text="A"
            swatch
            options={colours}
            disabled={scn ? t.kind !== "text" : !can}
            onPick={set("color", (l, c) => (l.kind === "text" ? { op: "update", id: l.id, patch: { color: ref(c) } } : null))}
          />
        );
      case "fill":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text="Fill"
            swatch
            options={colours}
            disabled={!can}
            onPick={set("background-color", (l, c) => patchStyle(l, { fill: ref(c) }))}
          />
        );
      case "stroke":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text="Stroke"
            swatch
            options={colours}
            disabled={!can}
            onPick={set("border-color", (l, c) => patchStyle(l, { stroke: ref(c) }))}
          />
        );
      case "weight":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text={`${first?.style?.strokeWidth ?? 1}`}
            options={rawChoices(["0", "1", "2", "4", "8"])}
            disabled={!can}
            onPick={(c) => (live ? void writeLive("border-width", `${c.value}px`) : run(t.layers.map((l) => patchStyle(l, { strokeWidth: Number(c.value) }))))}
          />
        );
      case "radius":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text="Radius"
            options={radii}
            disabled={!can}
            onPick={set("border-radius", (l, c) => patchStyle(l, { radius: ref(c) }))}
          />
        );
      case "padding":
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text="Padding"
            options={spaces}
            disabled={scn ? first?.kind !== "frame" || first.layout?.mode !== "stack" : !can}
            title={scn && first?.kind === "frame" && first.layout?.mode !== "stack" ? "Padding needs a Stack layout" : undefined}
            onPick={set("padding", (l, c) =>
              l.kind === "frame" && l.layout?.mode === "stack" ? { op: "update", id: l.id, patch: { layout: { ...l.layout, padding: ref(c) } } } : null,
            )}
          />
        );
      case "layout": {
        const mode = first?.kind === "frame" ? (first.layout?.mode ?? "free") : "free";
        const opts: Choice[] = [
          { id: "free", label: "Free", value: "free" },
          { id: "stack", label: "Stack", value: "stack" },
          { id: "grid", label: "Grid", value: "grid" },
        ];
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text={mode[0]!.toUpperCase() + mode.slice(1)}
            options={opts}
            disabled={scn ? first?.kind !== "frame" : !can}
            onPick={(c) => {
              if (live) return void writeLive("display", c.id === "grid" ? "grid" : c.id === "stack" ? "flex" : "block");
              run(
                t.layers.flatMap((l) =>
                  l.kind === "frame"
                    ? [
                        {
                          op: "update" as const,
                          id: l.id,
                          patch: {
                            layout:
                              c.id === "stack"
                                ? { mode: "stack" as const, direction: "column" as const }
                                : c.id === "grid"
                                  ? { mode: "grid" as const, columns: "1fr 1fr" }
                                  : { mode: "free" as const },
                          },
                        },
                      ]
                    : [],
                ),
              );
            }}
          />
        );
      }
      case "variant": {
        const props = first?.kind === "component" ? Object.entries(first.props ?? {}).slice(0, 2) : [];
        return (
          <span className="ed-sbar-props" data-ctl tabIndex={-1} title="Variant and key props">
            {props.length ? props.map(([k, v]) => `${k}: ${String(v)}`).join(" · ") : "Default"}
          </span>
        );
      }
      case "bold":
      case "italic":
      case "underline": {
        const css = {
          bold: ["font-weight", "700", "Bold  ⌘B"],
          italic: ["font-style", "italic", "Italic  ⌘I"],
          underline: ["text-decoration", "underline", "Underline  ⌘U"],
        }[id];
        const st = textControl(id, { live, canWrite: can, layerKind: first?.kind });
        return (
          <Btn
            id={id}
            label={css[2]!.split("  ")[0]!}
            title={st.why ?? css[2]!}
            pressed={tl ? !!tl[id] : undefined}
            disabled={!st.enabled}
            onClick={() => (tl ? toggleText(tl, id) : void writeLive(css[0]!, css[1]!))}
          >
            <span className={`ed-sbar-${id}`}>{id[0]!.toUpperCase()}</span>
          </Btn>
        );
      }
      case "link": {
        const st = textControl(id, { live, canWrite: can, layerKind: first?.kind });
        return (
          <span className="ed-sbar-pick">
            <Btn
              id={id}
              label="Link"
              title={st.why ?? "Link  ⌘K"}
              pressed={tl ? !!tl.href : undefined}
              disabled={!st.enabled}
              onClick={() => setLinkOpen((o) => !o)}
            >
              <LinkIcon />
            </Btn>
            {linkOpen && tl && (
              <LinkPop
                href={tl.href}
                onApply={(href) => {
                  setLinkOpen(false);
                  if (href) setText(tl, { href });
                  else if (tl.href) setText(tl, {}, ["href"]);
                }}
                onCancel={() => setLinkOpen(false)}
              />
            )}
          </span>
        );
      }
      case "list": {
        const st = textControl(id, { live, canWrite: can, layerKind: first?.kind });
        const kind = tl?.listStyle ?? "none";
        return (
          <Btn
            id={id}
            label={kind === "number" ? "Numbered list" : "Bulleted list"}
            title={st.why ?? `List: ${kind === "none" ? "off" : kind}`}
            pressed={tl ? kind !== "none" : undefined}
            disabled={!st.enabled}
            onClick={() =>
              tl &&
              (kind === "none"
                ? setText(tl, { listStyle: "bullet" })
                : kind === "bullet"
                  ? setText(tl, { listStyle: "number" })
                  : setText(tl, {}, ["listStyle"]))
            }
          >
            <ListIcon />
          </Btn>
        );
      }
      case "align": {
        const st = textControl(id, { live, canWrite: can, layerKind: first?.kind });
        return (
          <Pick
            id={id}
            label={pickerLabel(id)}
            text={{ left: "Left", center: "Centre", right: "Right" }[tl?.align ?? "left"]}
            title={st.why}
            options={rawChoices([
              ["Left", "left"],
              ["Centre", "center"],
              ["Right", "right"],
            ])}
            disabled={!st.enabled}
            onPick={(c) => (tl ? setText(tl, { align: c.value as "left" | "center" | "right" }) : void writeLive("text-align", c.value ?? "left"))}
          />
        );
      }
      case "boolean":
        return (
          <Btn id={id} label="Boolean" title={`Boolean (${COMING})`} disabled>
            <span>∪</span>
          </Btn>
        );
      case "alignMany":
        return (
          <Pick
            id={id}
            label="Align"
            text="Align"
            options={ALIGN_MANY.map((a) => ({ id: a.id, label: a.label, value: a.id }))}
            disabled={!scn || !sameParent}
            title={!scn ? COMING : !sameParent ? "Layers must share a frame" : undefined}
            onPick={(c) => {
              const to = alignBoxes(
                t.layers.map((l) => ({ id: l.id, ...l.box })),
                c.id as AlignId,
              );
              run(t.layers.flatMap((l) => (to.has(l.id) ? [{ op: "update" as const, id: l.id, patch: { box: { ...l.box, ...to.get(l.id)! } } }] : [])));
            }}
          />
        );
      case "stack":
        return (
          <Btn id={id} label="Stack" title={scn ? "Stack  ⇧A" : COMING} disabled={!scn || !sameParent} onClick={() => wrap(true)}>
            <span>Stack</span>
          </Btn>
        );
      case "wrap":
        return (
          <Btn id={id} label="Wrap in frame" title={scn ? "Wrap in frame" : COMING} disabled={!scn || !sameParent} onClick={() => wrap(false)}>
            <span>Wrap in frame</span>
          </Btn>
        );
      case "ask":
        return (
          <Btn
            id={id}
            label="Ask about this"
            title="Ask about this"
            onClick={() => {
              const e = t.els[0];
              compose({
                text: "",
                ...(e
                  ? {
                      target: {
                        frameId: e.frameId,
                        name: e.name,
                        element: {
                          src: e.src,
                          name: e.name,
                          isComponent: e.isComponent,
                          box: e.box,
                          ...(e.usage ? { usage: e.usage } : {}),
                        },
                      },
                    }
                  : {}),
              });
            }}
          >
            <SparkIcon />
          </Btn>
        );
      case "done":
        return (
          <button type="button" className="ed-sbar-btn ed-sbar-done" data-ctl data-testid="editor-selbar-done" title="Done  ↵" onClick={() => onDoneText?.()}>
            <span>Done</span>
            <span className="ed-sbar-kbd" aria-hidden="true">
              ↵
            </span>
          </button>
        );
      case "lock":
        return (
          <Btn
            id={id}
            label={t.locked ? "Unlock" : "Lock from agents"}
            title={`${t.locked ? "Unlock" : "Lock from agents"}  L`}
            pressed={t.locked}
            disabled={!scn && !commands.setLock}
            onClick={toggleLock}
          >
            <LockIcon />
          </Btn>
        );
      case "comment":
        return (
          <Btn id={id} label="Comment" title="Comment" onClick={() => view.getState().openComment(commentTargetOf(t))}>
            <CommentIcon />
          </Btn>
        );
      case "more":
        return (
          <Pick
            id={id}
            label="More"
            text="⋯"
            icon
            options={[
              { id: "duplicate", label: "Duplicate", value: "⌘D" },
              { id: "delete", label: "Delete", value: "⌫" },
            ]}
            onPick={(c) => (c.id === "duplicate" ? duplicate() : remove())}
          />
        );
      default:
        return null;
    }
  };

  function toggleLock() {
    const name = t.els[0]?.name ?? t.layers[0]?.name ?? "element";
    const word = `${!t.locked ? "Locked" : "Unlocked"} ${name}`;
    if (scn) {
      run(t.layers.map((l) => ({ op: "update" as const, id: l.id, patch: { locked: !t.locked } })));
      announce(word);
      return;
    }
    const key = commands.lockKeyOf;
    const srcs = [...new Set(t.els.map((e) => e.src))].filter((s) => isLocked(locks, s, key) === t.locked);
    void Promise.all(srcs.map((s) => commands.setLock?.(s, !t.locked))).then(
      () => announce(word),
      () => say("Couldn't change the lock"),
    );
  }
  function duplicate() {
    if (!scn) return structure("duplicate");
    const ops: SceneOp[] = [];
    const ids: string[] = [];
    const copy = (l: Layer, parent: string | null, dx: number): string => {
      const id = newLayerId();
      ops.push({ op: "create", layer: { ...l, id, parent, box: { ...l.box, x: l.box.x + dx, y: l.box.y + dx } } as Layer });
      for (const k of scene.children[l.id] ?? []) copy(scene.layers[k]!, id, 0);
      return id;
    };
    for (const l of t.layers) ids.push(copy(l, l.parent, 16));
    run(ops);
    selectLayers(ids);
  }
  function remove() {
    if (!scn) return structure("delete");
    run(t.layers.map((l) => ({ op: "delete" as const, id: l.id })));
    view.getState().setDrawSelection([]);
  }
  /** Wrap the picked layers in a new frame (Stack: with a Stack layout, ordered along its direction). */
  function wrap(stack: boolean) {
    const parent = t.layers[0]?.parent ?? null;
    if (!sameParent || !t.layers.length) return;
    const b = boundsOf(t.layers.map((l) => l.box));
    const dir = b.w > b.h ? "row" : "column";
    const kids = stack ? [...t.layers].sort((p, q) => (dir === "row" ? p.box.x - q.box.x : p.box.y - q.box.y)) : t.layers;
    const id = newLayerId();
    const ops: SceneOp[] = [
      {
        op: "create",
        layer: {
          id,
          kind: "frame",
          parent,
          name: stack ? "Stack" : "Frame",
          box: { x: b.x, y: b.y, w: b.w, h: b.h },
          ...(stack ? { layout: { mode: "stack", direction: dir } } : {}),
        } as Layer,
      },
    ];
    for (const l of kids) {
      ops.push({ op: "move", id: l.id, parent: id });
      ops.push({ op: "update", id: l.id, patch: { box: { ...l.box, x: l.box.x - b.x, y: l.box.y - b.y } } });
    }
    run(ops);
    selectLayers([id]);
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const ctls = [...(bar.current?.querySelectorAll<HTMLElement>("[data-ctl]:not(:disabled)") ?? [])];
    const at = ctls.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || e.altKey || e.metaKey || e.ctrlKey) return;
    const next = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? ctls.length - 1 : null;
    const tabTo = e.key === "Tab" ? tabFrom(at, ctls.length, e.shiftKey) : undefined;
    const to = e.key === "Tab" ? tabTo : next === null ? undefined : Math.max(0, Math.min(ctls.length - 1, next));
    if (to === undefined) return;
    if (to === null) return; // Tab past either end leaves the bar
    e.preventDefault();
    ctls[to]!.focus();
  };

  return (
    <>
      <div
        ref={bar}
        className="ed-sbar"
        role="toolbar"
        aria-label={typing ? "Text" : allLike ? `Selection, ${likeAll?.count ?? liveMatches}` : `${t.name} styling`}
        aria-orientation="horizontal"
        data-testid="editor-selbar"
        data-kind={t.kind}
        data-source={t.source}
        data-state={ringState ?? "open"}
        data-mode={typing ? "text-edit" : allLike ? "like-all" : undefined}
        data-reduced={reduced ? "" : undefined}
        hidden={hidden}
        onKeyDown={onKeyDown}
      >
        <Roving>
          {ids.map((id) => (
            <Fragment key={id}>
              {/* Make this sits before the bar's fixed tail (ask, comment, lock, more), so More stays last. */}
              {id === "ask" && scn && !typing && <MakeThisButton scene={scene} layers={t.layers} frames={frames} />}
              <span className="ed-sbar-slot" data-control={id}>
                {control(id)}
              </span>
            </Fragment>
          ))}
        </Roving>
        {notice && (
          <span className="ed-sbar-note" role="status">
            {notice}
          </span>
        )}
      </div>
      {/* A drawn layer's name tab. A live element's is the overlay's (SelectionChip.tsx): one tab per selection (#1191). */}
      {scn && (
        <div ref={tag} className="k-selchip ed-sbar-tag" data-testid="editor-selbar-tag" aria-hidden="true" hidden={hidden}>
          {t.count > 1 ? `${t.count} layers` : t.els[0]?.shared ? sharedName(t.name) : t.name}
        </div>
      )}
    </>
  );
}

/** One tab stop for the whole bar: the first control is tabbable, the rest are reached by the arrows (a toolbar's roving tabindex). */
function Roving({ children }: { children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = el.current;
    if (!root) return;
    const sync = () => {
      const ctls = [...root.querySelectorAll<HTMLElement>("[data-ctl]")];
      const active = ctls.find((c) => c === document.activeElement) ?? ctls.find((c) => !(c as HTMLButtonElement).disabled);
      for (const c of ctls) c.tabIndex = c === active ? 0 : -1;
    };
    sync();
    root.addEventListener("focusin", sync);
    const mo = new MutationObserver(sync);
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    return () => {
      root.removeEventListener("focusin", sync);
      mo.disconnect();
    };
  }, []);
  return (
    <div ref={el} className="ed-sbar-row" style={{ display: "contents" }}>
      {children}
    </div>
  );
}

function Btn({
  id,
  label,
  title,
  pressed,
  disabled,
  onClick,
  children,
}: {
  id: ControlId;
  label: string;
  title: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  const keyMatch = title.match(/\s{2}(.+)$/);
  const tipProps = keyMatch ? tip(label, keyMatch[1]) : tip(title);
  return (
    <button
      type="button"
      className="ed-sbar-btn"
      data-ctl
      data-testid={`editor-selbar-${id}`}
      aria-label={label}
      {...tipProps}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** The Link popover: one input; Enter applies, Esc cancels, empty removes the link, a bad target says why and stays open. */
function LinkPop({ href, onApply, onCancel }: { href?: string; onApply(href: string): void; onCancel(): void }) {
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <div className="v-menu ed-sbar-menu ed-sbar-link" data-pop role="group" aria-label="Link">
      <input
        ref={input}
        className="ed-sbar-link-in"
        data-testid="editor-selbar-link-input"
        aria-label="Link address"
        aria-invalid={err ? true : undefined}
        placeholder="https://"
        defaultValue={href ?? ""}
        onChange={() => setErr(null)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            const v = e.currentTarget.value.trim();
            const bad = linkError(v);
            if (bad) setErr(bad);
            else onApply(v);
          }
        }}
      />
      {err && (
        <span className="ed-sbar-link-err" role="alert">
          {err}
        </span>
      )}
    </div>
  );
}

/** A control that opens a menu of choices, tokens first. */
function Pick({
  id,
  label,
  text,
  options,
  onPick,
  disabled,
  swatch,
  icon,
  title,
}: {
  id: ControlId;
  label: string;
  text: string;
  options: readonly Choice[];
  onPick?: (c: Choice) => void;
  disabled?: boolean;
  swatch?: boolean;
  icon?: boolean;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [open]);
  const items = () => [...(wrap.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
  return (
    <span
      className="ed-sbar-pick"
      ref={wrap}
      onKeyDown={(e) => {
        // V3-04 Esc ladder, rung 1: an open menu closes and focus goes back to its button; nothing else happens on this
        // press. Here rather than on the menu so it holds wherever the focus is, the button included: a menu opened
        // with the mouse leaves focus on the button, and the canvas would otherwise take the Esc and clear the selection (#1158).
        if (e.key !== "Escape" || !open) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        wrap.current?.querySelector<HTMLElement>("[data-ctl]")?.focus();
      }}
    >
      <button
        type="button"
        className="ed-sbar-btn"
        data-ctl
        data-testid={`editor-selbar-${id}`}
        aria-label={label}
        aria-haspopup={options.length ? "menu" : undefined}
        aria-expanded={options.length ? open : undefined}
        {...tip(title ?? (disabled && options.length ? `${label} (${COMING})` : label))}
        disabled={disabled && options.length > 0}
        data-readout={options.length ? undefined : ""}
        onClick={(e) => {
          if (!options.length) return;
          // WebKit (Safari, the macOS app) doesn't focus a button on click: focus it, so the menu's keys (Esc) reach it.
          e.currentTarget.focus({ preventScroll: true });
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && options.length) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
            setTimeout(() => items()[0]?.focus(), 0);
          }
        }}
      >
        {swatch && <i className="ed-sbar-sw" aria-hidden="true" />}
        <span>{text}</span>
        {!icon && options.length > 0 && (
          <span className="ed-sbar-caret" aria-hidden="true">
            ▾
          </span>
        )}
      </button>
      {open && (
        <div
          className="v-menu ed-sbar-menu"
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            const xs = items();
            const at = xs.indexOf(document.activeElement as HTMLElement);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              e.stopPropagation();
              xs[(at + (e.key === "ArrowDown" ? 1 : -1) + xs.length) % xs.length]?.focus();
            }
          }}
        >
          {options.map((o) => (
            <button
              type="button"
              role="menuitem"
              key={o.id}
              className="v-li"
              data-testid={`editor-selbar-opt-${o.id}`}
              onClick={() => {
                setOpen(false);
                onPick?.(o);
                wrap.current?.querySelector<HTMLElement>("[data-ctl]")?.focus();
              }}
            >
              {o.swatch && <i className="ed-sbar-sw ed-sbar-sw--opt" style={{ background: o.swatch }} aria-hidden="true" />}
              {o.label}
              {id === "more" && o.value && <span className="k2">{o.value}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

const svg = (d: string) => (
  <svg
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);
const LockIcon = () => svg("M4.5 7.5h7v5.5h-7zM6 7.5V5.5a2 2 0 014 0v2");
const SparkIcon = () => svg("M8 1.8l1.5 3.7 3.7 1.5-3.7 1.5L8 12.2 6.5 8.5 2.8 7l3.7-1.5z");
const CommentIcon = () => svg("M3 3.5h10v7H7l-3 2.5v-2.5H3z");
const LinkIcon = () => svg("M6.5 9.5l3-3M7 5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11l-1 1A2.5 2.5 0 014.5 8.5l1-1");
const ListIcon = () => svg("M6 4.5h7M6 8h7M6 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01");

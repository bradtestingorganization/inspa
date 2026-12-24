/**
 * The overlay layer (master doc › E06 Overlay; E02 "What sits on top of what": layer 3, its chip layer 4): one layer
 * above every frame, in screen space, so its lines are one device pixel whatever the zoom. Frames stay shielded in
 * Select: the pointer reaches the canvas, and the editor hit-tests each frame's cached box tree (hit.ts), which the
 * in-frame overlay sends on `inspa:get-boxes` (bridge.ts) when the frame loads, renders, hot-updates or reloads.
 *
 * Hover (OV-1) and the selection's boxes and chip (OV-2, OV-3, OV-4) are placed from the camera, the frames and the
 * boxes, written to the DOM outside React at most once per animation frame (docs/polish.md); React renders only when
 * the selection itself changes.
 */
import "@inspa/kit/canvas.css";
import "@inspa/kit/surfaces.css";
import "./overlay.css";
import { dur, liquid } from "@inspa/kit/motion";
import { PROTOCOL_VERSION, type BoxesMessage, type LayerNode, type MarkBox } from "@inspa/protocol";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { sectionHit, sectionRootIn } from "./sectionHit.js";
import { SectionNote } from "./SectionNote.js";
import { linkOverlay } from "../layers/overlayLink.js";
import { useFrameTree } from "../layers/frameTree.js";
import { likeThisCount } from "../layers/matchingCount.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { toolOf } from "../view.js";
import { BoundaryMark } from "./Boundary.js";
import { boundaryAnnounce, boundaryOf, canEnter, confine, insideChip } from "./boundary-geometry.js";
import { createBridge, frameOrigin, type Bridge } from "./bridge.js";
import { type NoticeOffer, useOverlayCommands } from "./commands.js";
import { buildTree, chipPlacement, EMPTY_TREE, hitTest, refOf, siblingOf, type BoxTree, type ChipAvoid, TUCK_PX } from "./hit.js";
import type { Rect } from "../selectionBar/barModel.js";
import { announce } from "../regions.js";
import {
  announceText,
  chipText,
  createOverlayStore,
  elementKey,
  forgetLanded,
  landedPath,
  markHandled,
  OverlayContext,
  useOverlay,
  type ElementRef,
  type OverlayStore,
} from "./selection.js";
import { LikeRings, type MarqueePreview } from "./LikeRings.js";
import { commentTargetOf } from "../people/target.js";
import { Measure } from "./Measure.js";
import { ElementMarquee } from "./ElementMarquee.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { ReorderDrag } from "./ReorderDrag.js";
import { ResizeHandles } from "./ResizeHandles.js";
import { SpacingHandles } from "./SpacingHandles.js";
import { SelectionChip } from "./SelectionChip.js";
import { SelectionBar } from "../selectionBar/SelectionBar.js";
import { registerLockAnnouncer } from "./frame-lock.js";
import { isLocked, lockChip } from "./locks.js";
import { useBoundaryKeys } from "./useBoundaryKeys.js";
import { interactMessage, useInteractAttr } from "./interact.js";
import { indexOf, useOverlayKeys, walkTo } from "./useOverlayKeys.js";
import { useLockKeys, useLocks } from "./useLockKeys.js";
import { useDirectEdit } from "./useDirectEdit.js";
import { EDITING_TEXT_CHIP, FINDING_TEXT_CHIP, textEditingOf } from "./text-editing.js";
import { useStore } from "zustand";
import { selectFrame, useFramesStore } from "../frames/facts.js";
import { frameWords } from "./announce.js";
import { createShellCache, shellFiles } from "./shell.js";
import { frameDrawnLive } from "./drawnLive.js";

/** A frame's boxes are asked again when the pointer comes into it, unless they were asked this recently. */
const ENTER_MS = 100;
/** And while the pointer is over it, at most this often. */
const STALE_MS = 1000;
/** No words to type into. */
const SHAPES = /^(svg|path|g|circle|rect|line|polyline|polygon|ellipse|use|img|video|canvas|iframe|input|select|hr)$/;
/** The selection bar's height before it has measured (selection-bar.css › .ed-sbar). */
const BAR_HEIGHT = 36;
type ScreenRect = { x: number; y: number; width: number; height: number };
type BaseRect = { left: number; top: number; width: number; height: number };

/**
 * The selection ring and its chip on liquid.glide (master doc › V3-01 Motion › glide, M1, M7): one persistent marker
 * travels to the next element on snap, transform only, keeping its velocity when the selection moves again mid-flight.
 * Every other placement (a camera move, the first selection, reduced motion) goes through glide too, instantly, so the
 * kit's idea of where the marker is never goes stale. The target is the marker's own laid-out box moved by the screen
 * rect, at that box's size, so the scale stays 1 and the 2.5 px stroke never stretches; the ring's width and height
 * take the new element's size at once (no layout animation, M3).
 */
function createRingGlide() {
  const bases = new WeakMap<HTMLElement, BaseRect>();
  const flights = new Map<HTMLElement, number>();
  let gen = 0;
  // The same box liquid.glide measures on its first call (its own transform cleared), read just before that call.
  const baseOf = (node: HTMLElement): BaseRect => {
    let b = bases.get(node);
    if (!b) {
      const saved = node.style.transform;
      node.style.transform = "";
      const r = node.getBoundingClientRect();
      node.style.transform = saved;
      b = { left: r.left, top: r.top, width: r.width || 1, height: r.height || 1 };
      bases.set(node, b);
    }
    return b;
  };
  return {
    /** True while `node` is on its way to the last target: a draw for anything but the camera leaves it alone. */
    flying: (node: HTMLElement) => flights.has(node),
    /** Moves `node` to screen point (x, y): on snap when `animate`, else at once (data-motion fade under reduced motion). */
    to(node: HTMLElement, x: number, y: number, animate: boolean, reduced: boolean) {
      const b = baseOf(node);
      const target = { left: b.left + x, top: b.top + y, width: b.width, height: b.height };
      const mine = ++gen;
      if (!animate || reduced) {
        flights.delete(node);
        void liquid.glide(node, target, { reduce: true });
        if (!reduced) node.dataset.motion = "snap";
        return;
      }
      flights.set(node, mine);
      void liquid.glide(node, target, { spring: "snap", reduce: false }).then(() => {
        if (flights.get(node) === mine) flights.delete(node);
      });
    },
  };
}

interface FrameBoxes {
  tree: BoxTree;
  asked: number;
}

/** How long the selected element may be missing from its page (a hot update between two renders) before it is gone. */
const GONE_MS = 500;

/**
 * A plain press on a live frame, in the frame's px, and what it selected (`ref`; null: no element was known there). The
 * boxes it was hit-tested on can be older than the page the person sees, so it is hit-tested again on each newer tree
 * until the page has `answered` boxes asked after the press, with no element still waiting for its source. A press that was
 * the second of a `double`-click takes that with it: `on` is what the double-click opened, if anything was known there.
 */
interface PendingPress {
  frameId: string;
  x: number;
  y: number;
  deep: boolean;
  ref: ElementRef | null;
  answered: boolean;
  double?: { e: MouseEvent; on: ElementRef | null };
}

const sameElement = (a: ElementRef, b: ElementRef) => a.frameId === b.frameId && a.src === b.src && a.nth === b.nth;

/** The same element in a new tree (after a hot update or a reload): the `nth` element written at its source. */
function findAgain(tree: BoxTree, e: ElementRef): ElementRef | null {
  let nth = 0;
  for (const n of tree.nodes) {
    if (n.box.src !== e.src) continue;
    // What the press knew and the tree doesn't: the shell ("on every screen") and the shared section it is in.
    if (nth === e.nth) return { ...refOf(e.frameId, tree, n.i), ...(e.shared && { shared: true }), ...(e.section && { section: e.section }) };
    nth++;
  }
  return null;
}

/**
 * The layer, on the editor's overlay store: `store`, else the one the editor provides above the canvas (so the chrome,
 * the inspector, reads the same selection), else its own (a canvas mounted alone, in tests).
 */
export function OverlayLayer({ store: storeProp }: { store?: OverlayStore } = {}) {
  const view = useViewApi();
  const provided = useContext(OverlayContext);
  const [own] = useState(() => ((storeProp ?? provided) ? null : createOverlayStore(view)));
  const store = (storeProp ?? provided ?? own)!;
  return (
    <OverlayContext.Provider value={store}>
      <OverlayDraw store={store} />
    </OverlayContext.Provider>
  );
}

function OverlayDraw({ store }: { store: OverlayStore }) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const simple = useView((s) => s.depth === "draft");
  const framesStore = useFramesStore();
  const viewSimple = useRef(simple);
  viewSimple.current = simple;
  const selection = useOverlay((s) => s.selection);
  // #1191 One like-this count: the selected frame's layers tree lists every instance (the box tree only the ones in
  // the frame's viewport), so the bar, ⌘⇧A, the announcement and the inspector's Applies to all count from it.
  // Kept for the last frame anything was selected on, so a new selection there counts at once (no reload per pick).
  const selFrameId = selection[0]?.frameId ?? null;
  const [likeFrameId, setLikeFrameId] = useState<string | null>(null);
  if (selFrameId && selFrameId !== likeFrameId) setLikeFrameId(selFrameId);
  const likeFrame = frames.find((f) => f.id === likeFrameId && !f.draft && !!f.src);
  const { tree: likeTree } = useFrameTree(likeFrame?.id ?? null, likeFrame?.src ?? null, 0);
  const likeTreeRef = useRef<{ frameId: string; nodes: LayerNode[]; truncated: boolean } | null>(null);
  likeTreeRef.current = likeFrame && likeTree.status === "ready" ? { frameId: likeFrame.id, nodes: likeTree.nodes, truncated: likeTree.truncated } : null;
  const likeAll = useOverlay((s) => s.likeAll);
  const interact = useOverlay((s) => s.interact);
  // The page in use: Move in hand and one page open. Putting Edit down lets go of what it had picked.
  const editing = useView((s) => toolOf(s) === "edit");
  const commenting = useView((s) => s.tool === "comment");
  const inUse = useView((s) => s.tool === "move" && s.draw === null && s.focusedFrame !== null);
  useEffect(() => store.getState().setInteract(inUse), [store, inUse]);
  useEffect(() => {
    if (!editing) store.getState().select(null);
  }, [store, editing]);
  // The page it was on was taken off the canvas (an undo, a delete).
  const pageGone = !!selFrameId && !frames.some((f) => f.id === selFrameId);
  useEffect(() => {
    if (pageGone) store.getState().select(null);
  }, [store, pageGone]);
  const unsized = useOverlay((s) => s.unsized);
  const reducedMotion = useView((s) => s.reducedMotion);
  // MO-SEL-2 / MO-SEL-4: ring + tab + bar share one lifecycle state (entering -> open -> closing on exit).
  const [ringState, setRingState] = useState<"entering" | "open" | "closing">("open");
  const [closingSel, setClosingSel] = useState<readonly ElementRef[]>([]);
  const prevSelCount = useRef(0);
  const [marqueePreview, setMarqueePreview] = useState<MarqueePreview | null>(null);
  const marqueeRectRef = useRef<ScreenRect | null>(null);
  // MO-SEL-10 "rings appear on release only": a press the marquee may grow from holds its select (`pendingSelect`) until
  // the marquee says it was a click; a drag drops it, so the element under the press never wears the ring mid-drag.
  const marqueeArmed = useRef(false);
  const pendingSelect = useRef<{ hit: ElementRef | null; add: boolean; press: PendingPress | null } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const prev = prevSelCount.current;
    prevSelCount.current = selection.length;
    if (selection.length > 0) {
      setClosingSel([]);
      if (prev === 0) {
        setRingState("entering");
        timer = setTimeout(() => setRingState("open"), reducedMotion ? 0 : dur.snap + 60);
      } else {
        setRingState("open");
      }
      return () => clearTimeout(timer);
    }
    if (prev > 0 && !reducedMotion) {
      setRingState("closing");
      timer = setTimeout(() => {
        setClosingSel([]);
        setRingState("open");
      }, dur.fade);
      return () => clearTimeout(timer);
    }
    setClosingSel([]);
    setRingState("open");
  }, [selection, reducedMotion]);
  useEffect(() => {
    if (selection.length > 0) setClosingSel(selection);
  }, [selection]);
  // OV-10: the entered component instance, if any (its own store; ↵ enters, Esc leaves, double-click enters).
  const boundary = boundaryOf(store);
  const inside = useStore(boundary, (s) => s.inside);
  useBoundaryKeys(store, boundary, simple);
  // OV-9: while text is being typed into, no handles and the chip says "Editing text".
  const typing = useStore(textEditingOf(store), (s) => s.editing) !== null;
  // #1622: the host is still looking up where the text is written (past 300 ms): the chip says it is working.
  const finding = useStore(textEditingOf(store), (s) => s.pending?.shows === true);
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLDivElement>(null);
  // OV-11: the host's locks (from agents), L toggles the selection's, and the live region says so.
  const commands = useOverlayCommands();
  const locks = useLocks(commands);
  const locksRef = useRef({ locks, keyOf: commands.lockKeyOf });
  locksRef.current = { locks, keyOf: commands.lockKeyOf };
  const [announceLock] = useState(() => (text: string) => {
    if (live.current) live.current.textContent = text;
    announce(text);
  });
  useLockKeys(store, commands, locks, announceLock);
  const { selected } = commands;
  useEffect(() => selected?.(selection), [selected, selection]);
  useEffect(() => registerLockAnnouncer(store, announceLock), [store, announceLock]);
  // Direct edits (↵ / double-click text, ⌘D, Delete, ⌘↑ ⌘↓): written to the code with no agent; the notice says how it went.
  const [notice, setNotice] = useState<{ text: string; failed: boolean; offer?: NoticeOffer } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A notice with an action stays while the pointer or the keyboard is on it, then goes after its time.
  const noticeHold = useCallback((ms: number | null) => {
    clearTimeout(noticeTimer.current);
    if (ms !== null) noticeTimer.current = setTimeout(() => setNotice(null), ms);
  }, []);
  const notify = useCallback(
    (text: string, failed = false, offer?: NoticeOffer) => {
      announceLock(text);
      setNotice(offer ? { text, failed, offer } : { text, failed });
      noticeHold(offer ? 10000 : failed ? 6000 : 2500);
    },
    [announceLock, noticeHold],
  );
  const directEdit = useDirectEdit({
    store,
    commands,
    bridge: (id) => bridges.current.get(id)?.bridge,
    tree: (id) => trees.current.get(id)?.tree,
    iframe: (id) => {
      for (const f of layer.current?.parentElement?.querySelectorAll<HTMLElement>("[data-frame]") ?? [])
        if (f.dataset.frame === id) return f.querySelector("iframe");
      return null;
    },
    inside: () => boundary.getState().inside,
    notify,
  });
  const directRef = useRef(directEdit);
  directRef.current = directEdit;
  const framesRef = useRef<readonly Frame[]>(frames);
  framesRef.current = frames;
  // #1413 (C07): an HTML/CSS project's shared sections; a plain press inside one selects the section.
  const sections = useDoc((s) => s.sections);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  // SR-4: the shell (what every route draws: the app's root, <main>, the Sidebar). A plain press on it selects the
  // screen; ⌘-click reaches it, marked "on every screen". One frame per route counts: a state of a screen repeats its
  // route's files. Classified once per tree and shell set (shell.ts), so hover stays a lookup on the cached tree.
  const [shellCache] = useState(createShellCache);
  const pageSrcs = useOverlay((s) => s.srcs);
  const layouts = useDoc((s) => s.pages.layouts);
  useEffect(() => {
    const byRoute: Record<string, readonly string[]> = {};
    for (const f of frames) {
      if (f.draft || !f.src || f.stateOf || !f.route) continue;
      const srcs = pageSrcs[f.id];
      if (srcs?.length && !byRoute[f.route]) byRoute[f.route] = srcs;
    }
    const shell = shellFiles(byRoute, layouts ?? []);
    shellCache.set(shell);
    // How many shell files are known, for tests and the polish pass (0: plain presses select elements as before).
    if (layer.current) layer.current.dataset.shell = String(shell.size);
  }, [frames, pageSrcs, layouts, shellCache]);
  const trees = useRef(new Map<string, FrameBoxes>());
  // The one like-this count for `el` (layers/matchingCount.ts likeThisCount); until the layers tree is known, the
  // matches in the box tree (same source and call site), which are the ones the like rings can draw.
  const likeCountOf = useCallback((el: ElementRef): number => {
    const lt = likeTreeRef.current;
    const n = lt && lt.frameId === el.frameId ? likeThisCount(lt, el) : null;
    if (n !== null) return n;
    const bt = trees.current.get(el.frameId)?.tree;
    return bt ? bt.nodes.reduce((k, x) => (x.box.src === el.src && (x.box.usage ?? "") === (el.usage ?? "") ? k + 1 : k), 0) : 0;
  }, []);
  const [treeOf] = useState(() => (id: string) => trees.current.get(id)?.tree);
  const bridges = useRef(new Map<string, { src: string; bridge: Bridge }>());
  const [bridgeOf] = useState(() => (id: string) => bridges.current.get(id)?.bridge);
  const schedule = useRef<() => void>(() => {});
  /** The selection was cleared because its element is gone after a reload (the live region says so). */
  const lost = useRef(false);
  // A reload finds the last selection again by source location, once its frame's boxes arrive (kept in localStorage).
  const restore = useRef<{ frameId: string; src: string; nth: number } | null>(null);
  useEffect(() => {
    try {
      const raw = localStorage.getItem("inspa:last-selection");
      if (raw) restore.current = JSON.parse(raw) as { frameId: string; src: string; nth: number };
    } catch {
      // No storage: nothing to restore.
    }
    return store.subscribe((s) => {
      try {
        const e = s.selection[0];
        if (e) restore.current = null;
        if (e) localStorage.setItem("inspa:last-selection", JSON.stringify({ frameId: e.frameId, src: e.src, nth: e.nth }));
        else if (!restore.current) localStorage.removeItem("inspa:last-selection");
      } catch {
        // Private window: the selection just isn't remembered.
      }
    });
  }, [store]);
  // OV-2 ↵ ⇧↵ Tab ⇧Tab, OV-4 ⌘⇧A, OV-14 I and V (useOverlayKeys.ts), on the cached box trees.
  const keyDeps = useMemo(
    () => ({
      tree: (frameId: string) => trees.current.get(frameId)?.tree ?? null,
      ref: (frameId: string, tree: BoxTree, i: number) => confine(boundary.getState().inside, refOf(frameId, tree, i)),
      likeCount: (el: ElementRef) => likeCountOf(el),
    }),
    [boundary, likeCountOf],
  );
  useOverlayKeys(store, keyDeps);
  // DR-12: the selection bar's Select parent is ⇧↵'s walk (the frame's box tree, confined to an entered component).
  const barParentOf = useCallback(
    (e: ElementRef): ElementRef | null => {
      const tree = trees.current.get(e.frameId)?.tree;
      const at = tree && indexOf(tree, e);
      const to = tree && at !== null && at !== undefined ? walkTo(tree, at, "parent") : null;
      return tree && to !== null ? keyDeps.ref(e.frameId, tree, to) : null;
    },
    [keyDeps],
  );
  const barRoot = useCallback(() => layer.current?.parentElement, []);
  useInteractAttr(
    store,
    useCallback(() => layer.current?.parentElement, []),
  );

  // Drawing: everything is placed from the camera, outside React, once per animation frame at most.
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    let raf = 0;
    let nextTimer = 0;
    let lastNextKey = "";
    const ring = createRingGlide();
    // What the last draw saw: the single selection's element (null for none or several) and the camera.
    let lastKey: string | null = null;
    let lastCam = view.getState().camera;
    const toScreen = (frameId: string, b: ElementRef["box"]) => {
      const f = framesRef.current.find((x) => x.id === frameId);
      if (!f) return null;
      const { x, y, zoom } = view.getState().camera;
      return { x: x + (f.x + b.x) * zoom, y: y + (f.y + b.y) * zoom, width: b.width * zoom, height: b.height * zoom };
    };
    const place = (node: HTMLElement, r: { x: number; y: number; width: number; height: number }) => {
      node.style.transform = `translate(${r.x}px, ${r.y}px)`;
      node.style.width = `${r.width}px`;
      node.style.height = `${r.height}px`;
    };
    // OV-9: the selection bar while typing (a sibling of this layer): below the box or not, and its height.
    const typingBar = () => {
      const b = el.parentElement?.querySelector<HTMLElement>("[data-testid=editor-selbar]");
      const shown = !!b && !b.hidden;
      return { barBelow: shown && b.dataset.side !== "above", barHeight: (shown && b.offsetHeight) || BAR_HEIGHT };
    };
    // #1793: what the selected element's tab must keep off: the text and icons inside it (the leaves of its box tree,
    // itself when it is only words),
    // the selection bar when it is drawn, and the canvas's safe bottom; a frame's root keeps its tab inside (T-SEL-06).
    const chipAvoid = (e: ElementRef, r: ScreenRect, chipWidth: number): ChipAvoid | undefined => {
      const tree = trees.current.get(e.frameId)?.tree;
      const idx = tree ? indexOf(tree, e) : null;
      if (!tree || idx === null) return undefined;
      const text: Rect[] = [];
      const walk = (i: number) => {
        const n = tree.nodes[i]!;
        if (!n.children.length && (i !== idx || !/^(img|video|canvas)$/.test(n.box.tag))) {
          const sr = toScreen(e.frameId, n.box);
          if (sr && sr.width > 0 && sr.height > 0) text.push({ x: sr.x, y: sr.y, w: sr.width, h: sr.height });
        }
        n.children.forEach(walk);
      };
      walk(idx);
      // The bar's own placement (SelectionBar writes it), so no layout is read per frame (the 50 ms long-task budget).
      const b = el.parentElement?.querySelector<HTMLElement>("[data-testid=editor-selbar]");
      const [bx, by, bw, bh] = (b && !b.hidden ? (b.dataset.rect ?? "") : "").split(",").map(Number);
      const br = bw ? { left: bx!, top: by!, width: bw, height: bh! } : null;
      const origin = { left: 0, top: 0 };
      const bottom = window.innerHeight;
      return {
        x: r.x,
        width: r.width,
        chipWidth,
        text,
        root: tree.nodes[idx]!.parent === null,
        ...(br && br.width > 0 ? { bar: { x: br.left - origin.left, y: br.top - origin.top, w: br.width, h: br.height } } : {}),
        ...(bottom !== undefined ? { bottom } : {}),
      };
    };
    const draw = () => {
      raf = 0;
      const s = store.getState();
      const hover = el.querySelector<HTMLElement>("[data-testid=editor-hover]")!;
      const chip = el.querySelector<HTMLElement>("[data-testid=editor-selbar-tag]");
      const chipH = chip ? chip.offsetHeight || 18 : 18;
      // Read with its height, before any write this frame, so it forces no extra layout (#1793).
      const chipW = chip ? chip.offsetWidth : 0;
      const hr = s.hover && !s.interact ? toScreen(s.hover.frameId, s.hover.box) : null;
      hover.hidden = !hr;
      if (hr) {
        place(hover, hr);
        hover.dataset.name = s.hover!.name;
      }
      // OV-11: a locked element's hover is grey.
      const { locks: lk, keyOf } = locksRef.current;
      const hoverLocked = !!hr && isLocked(lk, s.hover!.src, keyOf);
      hover.classList.toggle("k-hover--lock", hoverLocked);
      const ringNode = el.querySelector<HTMLElement>("[data-testid=editor-sel]");
      const memberNodes = el.querySelectorAll<HTMLElement>("[data-testid=editor-sel-bounds]");
      let primaryRect: ScreenRect | null = null;
      // V3-03 T-SEL-03 / MO-SEL-3 / MO-SEL-10: one ring in the whole editor (around single element or union of multi);
      // member rings sit inside for multi-selection. From nothing -> instant; selection -> next glides on snap;
      // marquee release seeds glide from the marquee rect. Camera moves place at once.
      const cam = view.getState().camera;
      const camMoved = cam !== lastCam;
      lastCam = cam;
      const reduced = view.getState().reducedMotion;
      const sel = s.selection;
      const selKey = sel.length ? sel.map((e) => `${e.frameId}|${e.src}|${e.nth}`).join(";") : null;
      const follows = selKey !== null && lastKey !== null && selKey !== lastKey;
      lastKey = selKey;
      if (sel.length && ringNode) {
        const rs = sel.map((e) => toScreen(e.frameId, e.box)).filter((r): r is NonNullable<typeof r> => !!r);
        if (rs.length) {
          const union: ScreenRect =
            rs.length === 1
              ? rs[0]!
              : (() => {
                  const x1 = Math.min(...rs.map((r) => r.x));
                  const y1 = Math.min(...rs.map((r) => r.y));
                  return {
                    x: x1,
                    y: y1,
                    width: Math.max(...rs.map((r) => r.x + r.width)) - x1,
                    height: Math.max(...rs.map((r) => r.y + r.height)) - y1,
                  };
                })();
          primaryRect = union;
          const marq = marqueeRectRef.current;
          marqueeRectRef.current = null;
          if (marq && !reduced) {
            ringNode.style.width = `${marq.width}px`;
            ringNode.style.height = `${marq.height}px`;
            ring.to(ringNode, marq.x, marq.y, false, true);
          }
          if (follows || camMoved || marq || !ring.flying(ringNode)) {
            ringNode.style.width = `${union.width}px`;
            ringNode.style.height = `${union.height}px`;
            ring.to(ringNode, union.x, union.y, (follows && !camMoved) || (!!marq && !reduced), reduced);
          }
        }
        if (sel.length > 1) {
          sel.forEach((e, i) => {
            const mr = toScreen(e.frameId, e.box);
            const mNode = memberNodes[i];
            if (mNode && mr) place(mNode, mr);
          });
        }
      }
      const nextNode = el.querySelector<HTMLElement>("[data-testid=editor-next-ring]");
      const typingNow = textEditingOf(store).getState().editing !== null;
      const single = !typingNow && sel.length === 1;
      const nextKey = single ? `${selKey}@${cam.x},${cam.y},${cam.zoom}` : "";
      if (nextKey !== lastNextKey) {
        lastNextKey = nextKey;
        window.clearTimeout(nextTimer);
        if (nextNode) {
          nextNode.hidden = true;
          nextNode.dataset.state = "closed";
        }
        if (nextKey) {
          nextTimer = window.setTimeout(() => {
            const cur = store.getState().selection;
            const n = el.querySelector<HTMLElement>("[data-testid=editor-next-ring]");
            if (!n || cur.length !== 1 || textEditingOf(store).getState().editing !== null) return;
            const firstEl = cur[0]!;
            const tree = trees.current.get(firstEl.frameId)?.tree;
            if (!tree) return;
            const idx = indexOf(tree, firstEl);
            const sib = idx !== null ? siblingOf(tree, idx, 1) : null;
            const nr = sib !== null ? toScreen(firstEl.frameId, tree.nodes[sib]!.box) : null;
            if (!nr) return;
            place(n, nr);
            n.hidden = false;
            n.dataset.state = "open";
          }, 80);
        }
      }
      if (chip && primaryRect) {
        const r = primaryRect;
        // The frame's top on screen: a selection near it wears the chip inside, off the header lane (V3-02 T-CV-06).
        const frameTop = sel[0] ? toScreen(sel[0].frameId, { x: 0, y: 0, width: 0, height: 0 })?.y : undefined;
        // OV-9: while typing, the chip never covers the text: with no room above it goes below the box and the bar.
        // #1793: near the frame's top, the tab keeps off the element's own text (its first line) and off the bar.
        const p = chipPlacement(
          r,
          chipH,
          0,
          4,
          frameTop,
          typingNow ? typingBar() : undefined,
          sel.length === 1 && (r.y - 4 - chipH < 0 || (frameTop !== undefined && r.y - frameTop < TUCK_PX)) ? chipAvoid(sel[0]!, r, chipW) : undefined,
        );
        if (p.inside) chip.dataset.inside = "";
        else delete chip.dataset.inside;
        // The ring's tab rides with it, on the same glide (V3-01 snap: "the selection ring and its tab").
        if (follows || camMoved || !ring.flying(chip)) ring.to(chip, p.x ?? r.x, p.y, follows && !camMoved, reduced);
        if (p.below) chip.dataset.below = "";
        else delete chip.dataset.below;
      }
      // OV-13 (V3-03 › Lock chip): a locked selection's "Locked" chip sits inside the ring's top-right; the tab keeps the name.
      const selLock = el.querySelector<HTMLElement>("[data-testid=editor-lockchip]");
      if (selLock && primaryRect) {
        const r = primaryRect;
        // Its right edge 4 px in from the ring's: the -100% is the chip's own width. A ring narrower than the chip (a
        // Paid pill) can't hold it, and inside it would cover the element itself; the board is silent there (#1191), so it
        // sits just outside the ring's right edge, top-aligned, clear of the tab above the ring's left; or outside its
        // left edge when the right would run past the safe area (under the inspector).
        const w = selLock.offsetWidth || 0;
        if (r.width >= w + 8) {
          delete selLock.dataset.outside;
          selLock.style.transform = `translate(${Math.round(r.x + r.width - 4)}px, ${Math.round(r.y + 4)}px) translateX(-100%)`;
        } else {
          const rootEl = el.parentElement;
          const canvas = rootEl?.closest<HTMLElement>(".ed-canvas") ?? rootEl?.querySelector<HTMLElement>(".ed-canvas") ?? rootEl;
          const limit = rootEl && canvas ? rootEl.clientWidth - canvasSafeArea(canvas).right : Number.POSITIVE_INFINITY;
          const right = r.x + r.width + 4 + w <= limit;
          selLock.dataset.outside = right ? "right" : "left";
          selLock.style.transform = `translate(${Math.round(right ? r.x + r.width + 4 : r.x - 4 - w)}px, ${Math.round(r.y)}px)`;
        }
      }
      // OV-10: the clip at the entered instance's frame, its purple edge at the instance's box inside it.
      const clip = el.querySelector<HTMLElement>("[data-testid=editor-boundary-clip]");
      const inside = boundary.getState().inside;
      const f = inside && framesRef.current.find((x) => x.id === inside.frameId);
      if (clip && inside && f) {
        const fr = toScreen(f.id, { x: 0, y: 0, width: f.w, height: f.h });
        const ir = toScreen(f.id, inside.box);
        const edge = clip.firstElementChild as HTMLElement | null;
        if (fr && ir && edge) {
          place(clip, fr);
          place(edge, { x: ir.x - fr.x, y: ir.y - fr.y, width: ir.width, height: ir.height });
        }
      }
    };
    const request = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    schedule.current = request;
    request();
    const offView = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera) request();
    });
    const offStore = store.subscribe(request);
    const offBoundary = boundary.subscribe(request);
    return () => {
      offView();
      offStore();
      offBoundary();
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(nextTimer);
      schedule.current = () => {};
    };
  }, [view, store, boundary]);
  useEffect(() => {
    schedule.current();
  }, [locks, typing, inside, selection]);
  // OV-9: while typing, the chip sits under the selection bar when there is no room above; the bar morphs into text
  // controls and may flip sides on its own frame, so a change to its side or size places the chip again.
  useEffect(() => {
    if (!typing) return;
    const b = layer.current?.parentElement?.querySelector<HTMLElement>("[data-testid=editor-selbar]");
    if (!b) return;
    const again = () => schedule.current();
    const mo = new MutationObserver(again);
    mo.observe(b, { attributes: true, attributeFilter: ["data-side", "hidden"] });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
    ro?.observe(b);
    return () => {
      mo.disconnect();
      ro?.disconnect();
    };
  }, [typing]);

  // SY-2: the selection, said in a polite live region.
  useEffect(() => {
    const node = live.current;
    if (!node) return;
    let last = store.getState().selection;
    return store.subscribe((s) => {
      if (s.selection === last) return;
      const gone = last.length > 0 && s.selection.length === 0 && lost.current;
      last = s.selection;
      const first = s.selection[0];
      const frame = framesRef.current.find((f) => f.id === first?.frameId);
      // "3 like this": the elements on the frame written where the primary is (what ⌘⇧A selects).
      const tree = first ? trees.current.get(first.frameId)?.tree : undefined;
      const likeThis = first && tree ? likeCountOf(first) : 0;
      // "md, light": the frame's size and theme, in the words its header chips use (announce.ts).
      const facts = framesStore.getState();
      const words = frame ? frameWords(frame, selectFrame(facts, frame.id), facts.viewports, viewSimple.current) : [];
      const msg = gone ? "The selected element is gone after a reload. Selection cleared." : announceText(s.selection, frame?.name, likeThis, words);
      node.textContent = msg;
      announce(msg);
      lost.current = false;
    });
  }, [store, framesStore, likeCountOf]);
  useEffect(() => {
    const node = live.current;
    if (!node) return;
    return boundary.subscribe((b, prev) => {
      if (b.inside !== prev.inside) {
        const msg = boundaryAnnounce(b.inside, prev.inside);
        node.textContent = msg;
        announce(msg);
      }
    });
  }, [boundary]);

  // One bridge per live frame; its box tree is asked again whenever the frame says it (re)rendered.
  useEffect(() => {
    const el = layer.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    // Matched on the dataset rather than a selector built from the id: no escaping to get right (jsdom has no CSS.escape).
    const iframeOf = (id: string): HTMLIFrameElement | null => {
      for (const f of root.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
      return null;
    };
    const refresh = (id: string) => {
      const b = bridges.current.get(id);
      if (!b) return;
      const entry = trees.current.get(id) ?? { tree: EMPTY_TREE, asked: 0 };
      entry.asked = performance.now();
      trees.current.set(id, entry);
      void b.bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes");
    };
    /** The boxes of frame `id` as its page has them now: an answer, or sent by the page because they changed. */
    const onBoxes = (id: string, m: BoxesMessage) => {
      const tree = buildTree(m.boxes);
      trees.current.set(id, { tree, asked: trees.current.get(id)?.asked ?? 0 });
      el.dataset.boxes = String([...trees.current.values()].reduce((n, t) => n + t.tree.nodes.length, 0));
      const press = pressed.current?.frameId === id ? pressed.current : null;
      if (press) {
        // Pressed again if it still holds: the row the person sees, not the loading text (or nothing) that was known.
        const now = store.getState().selection;
        const holds = press.ref ? now.length === 1 && sameElement(now[0]!, press.ref) : !now.length;
        const again = holds ? pressAgain.current(press, tree) : null;
        if (holds && (again || !m.pending)) store.getState().select((press.ref = again));
        if (again && press.double) press.double.on = doubleAgain.current(press.double.e, press.double.on);
        if (!holds || (press.answered && !m.pending)) pressed.current = null;
      }
      const s = store.getState();
      const want = restore.current;
      if (want && want.frameId === id && !s.selection.length) {
        const found = findAgain(tree, { ...want, box: { x: 0, y: 0, width: 0, height: 0 }, name: "", isComponent: false });
        if (found) {
          restore.current = null;
          s.setSelection([found]);
        }
      }
      // OV-2: the selection survives a hot reload by source location; if the element stays gone, it clears.
      if (s.selection.length && s.selection[0]!.frameId === id) {
        const again = s.selection.map((e) => findAgain(tree, e)).filter((e): e is ElementRef => !!e);
        const found = again.length === s.selection.length;
        // While the page's elements still wait for their source, one that is missing may only be waiting too.
        if (found || m.pending) {
          clearTimeout(gone.current);
          gone.current = undefined;
          if (found && JSON.stringify(again) !== JSON.stringify(s.selection)) store.setState({ selection: again });
        } else
          gone.current ??= setTimeout(() => {
            gone.current = undefined;
            const last = trees.current.get(id)?.tree;
            const sel = store.getState().selection;
            if (!last || sel[0]?.frameId !== id) return;
            const left = sel.map((e) => findAgain(last, e)).filter((e): e is ElementRef => !!e);
            if (!left.length) {
              lost.current = true;
              // The whole page may have loaded again and still be drawing: found then, unless the person pressed elsewhere.
              const { frameId, src, nth } = sel[0]!;
              restore.current = { frameId, src, nth };
            }
            store.setState({ selection: left });
          }, GONE_MS);
      }
      schedule.current();
      rehover.current();
    };
    const dropLanded = (id: string) => {
      if (id in store.getState().landed) store.setState((s) => ({ landed: forgetLanded(s.landed, id) }));
    };
    const keep = new Set<string>();
    for (const f of frames) {
      if (f.draft || !f.src) continue;
      keep.add(f.id);
      const had = bridges.current.get(f.id);
      if (had?.src === f.src) continue;
      had?.bridge.close();
      // SR-3: a new page; where the old one landed no longer says anything about this frame.
      dropLanded(f.id);
      const origin = frameOrigin(f.src, location.href);
      if (!origin) continue;
      const bridge = createBridge(window, () => iframeOf(f.id)?.contentWindow, origin);
      // Used on (IN-11): the page's srcs, which the overlay posts from an `inspa:note-markers` on (none to draw here).
      const askSrcs = () => bridge.post({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [] });
      bridge.onMessage((m) => {
        if (m.type === "inspa:boxes") return onBoxes(f.id, m);
        directRef.current.onFrameMessage(f.id, m);
        // The page runs the changed code once it proves the same element with another token (before that, a read of the
        // element's source would be refused as behind the file): what reads that source reads it again.
        let ran = m.type === "inspa:hot-update";
        if (m.type === "inspa:select" || m.type === "inspa:selection-proof") {
          const { src, tokens } = m.type === "inspa:select" ? m : m.element;
          const token = tokens?.[src];
          if (token && token !== proof.current?.token) {
            ran = proof.current?.src === src || (m.type === "inspa:select" && !!m.restored);
            proof.current = { src, token };
          }
        }
        if (ran && store.getState().selection[0]?.frameId === f.id) store.setState((s) => ({ rev: s.rev + 1 }));
        if (m.type === "inspa:page-srcs") store.setState((s) => ({ srcs: { ...s.srcs, [f.id]: m.srcs } }));
        // SR-3: the page the frame shows now (Interact followed a link, or the app redirected).
        if (m.type === "inspa:route" || m.type === "inspa:ready") {
          const path = landedPath(m.url);
          if (path && store.getState().landed[f.id] !== path) store.setState((s) => ({ landed: { ...s.landed, [f.id]: path } }));
        }
        if (m.type === "inspa:ready") askSrcs();
        if (m.type === "inspa:ready" || m.type === "inspa:source" || m.type === "inspa:hot-update") refresh(f.id);
        if (m.type === "inspa:ready" || m.type === "inspa:hot-update") {
          for (const fn of paintListeners.current) fn(f.id);
        }
        // A ⌘-click while the app's frame has the keyboard, forwarded by the in-frame overlay.
        const act = interactMessage(m, store.getState().interact);
        if (act) {
          const { x, y, add } = act;
          // The app may have changed since the last boxes (that is what Interact is for): hit-test fresh ones.
          void bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes").then((b) => {
            const tree = b ? buildTree(b.boxes as MarkBox[]) : trees.current.get(f.id)?.tree;
            if (b && tree) trees.current.set(f.id, { tree, asked: performance.now() });
            const hit = tree && hitTest(tree, x, y, true);
            if (tree && hit && store.getState().interact) store.getState().select(confine(boundary.getState().inside, refOf(f.id, tree, hit.i)), add);
          });
        }
      });
      bridges.current.set(f.id, { src: f.src, bridge });
      trees.current.delete(f.id);
      askSrcs();
      refresh(f.id);
    }
    for (const [id, b] of bridges.current) {
      if (keep.has(id)) continue;
      b.bridge.close();
      bridges.current.delete(id);
      trees.current.delete(id);
      dropLanded(id);
      if (!frames.some((f) => f.id === id)) store.setState((s) => ({ srcs: Object.fromEntries(Object.entries(s.srcs).filter(([k]) => k !== id)) }));
    }
    // A frame's load (capture: load does not bubble) means a new page: ask for its boxes.
    const onLoad = (e: Event) => {
      const id = (e.target as Element | null)?.closest?.<HTMLElement>("[data-frame]")?.dataset.frame;
      if (id && e.target instanceof HTMLIFrameElement) {
        refresh(id);
        for (const fn of paintListeners.current) fn(id);
      }
    };
    root.addEventListener("load", onLoad, true);
    // The page may have changed with no message (its data arrived, a timer ran): a frame is asked again when the
    // pointer comes into it, and while the pointer is over it at most once a STALE_MS (one small message, answered
    // off the pointer's path: the hover keeps using the tree it has until the answer comes).
    retry.current = (id: string, entered: boolean) => {
      const t = trees.current.get(id);
      if (!t || performance.now() - t.asked > (entered ? ENTER_MS : STALE_MS)) refresh(id);
    };
    return () => root.removeEventListener("load", onLoad, true);
  }, [frames, store, boundary]);
  const retry = useRef<(id: string, entered: boolean) => void>(() => {});
  /** The page's last proof of its selection: where it is written, and the token bound to that text. */
  const proof = useRef<{ src: string; token: string } | null>(null);
  const gone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressed = useRef<PendingPress | null>(null);
  const pressAgain = useRef<(press: PendingPress, tree: BoxTree) => ElementRef | null>(() => null);
  const doubleAgain = useRef<(e: MouseEvent, on: ElementRef | null) => ElementRef | null>(() => null);
  /** Selects what a press hit, and asks the page for its boxes as they are now, to press again on them. */
  const press = useCallback(
    (hit: ElementRef | null, add: boolean, p: PendingPress | null) => {
      store.getState().select(hit, add);
      pressed.current = p;
      if (!p) return;
      void bridges.current
        .get(p.frameId)
        ?.bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes")
        .then((m) => {
          p.answered = true;
          if (m && !m.pending && pressed.current === p) pressed.current = null;
        });
    },
    [store],
  );
  const paintListeners = useRef(new Set<(frameId: string) => void>());

  // The Layers panel (PN-4) selects and hovers through this store, and finds an element's box in these trees.
  useEffect(
    () =>
      linkOverlay(view, {
        store,
        resolve: (frameId, src, nth) => {
          const tree = trees.current.get(frameId)?.tree;
          if (!tree) return null;
          const found = findAgain(tree, { frameId, src, nth, box: { x: 0, y: 0, width: 0, height: 0 }, name: "", isComponent: false });
          if (found) return found;
          // A component instance is found by its call site too (a Library insert answers with where it wrote the element);
          // `file:line` without a column matches any column, as the page's own lookup does.
          const site = (u: string | undefined) => !!u && (u === src || (src.split(":").length === 2 && u.startsWith(`${src}:`)));
          const at = tree.nodes.filter((n) => site(n.box.usage) || (n.box.src !== src && site(n.box.src)))[nth];
          // Not there yet: a page that changed with no message (an insert's hot reload) is asked for its boxes again.
          if (!at) retry.current(frameId, false);
          return at ? refOf(frameId, tree, at.i) : null;
        },
        sectionRef: (frameId, section) => {
          const tree = trees.current.get(frameId)?.tree;
          const i = tree ? sectionRootIn(tree, section) : null;
          if (!tree || i === null) {
            // Not drawn yet (the frame just came live): ask the page for its boxes again.
            retry.current(frameId, false);
            return null;
          }
          return { ...refOf(frameId, tree, i), section: section.name };
        },
        boxesFor: (frameId, sources) => {
          const tree = trees.current.get(frameId)?.tree;
          if (!tree || !sources.length) return [];
          const stripLoc = (s: string) => s.replace(/:\d+(?::\d+)?$/, "");
          const match = (cand: string, q: string) => {
            if (cand === q || cand.endsWith(`/${q}`) || q.endsWith(`/${cand}`)) return true;
            const fc = stripLoc(cand);
            const fq = stripLoc(q);
            return !!fc && !!fq && (fc === fq || fc.endsWith(`/${fq}`) || fq.endsWith(`/${fc}`));
          };
          return tree.nodes
            .filter((n) => !!n.box.src && sources.some((q) => match(n.box.src!, q) || (n.box.usage ? match(n.box.usage, q) : false)))
            .map((n) => refOf(frameId, tree, n.i));
        },
        onFramePaint: (fn) => {
          paintListeners.current.add(fn);
          return () => {
            paintListeners.current.delete(fn);
          };
        },
      }),
    [view, store],
  );
  /** Hit-tests the last pointer position again, when a frame's boxes arrive. */
  const rehover = useRef<() => void>(() => {});

  useEffect(
    () => () => {
      for (const b of bridges.current.values()) b.bridge.close();
      bridges.current.clear();
      clearTimeout(gone.current);
    },
    [],
  );

  // The pointer: hover on every move, a press on an element selects it (⇧ adds). ⌘ (Ctrl) reaches the deepest one.
  useEffect(() => {
    const el = layer.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    /** The frame the pointer is in, to tell when it comes into one. */
    let inFrame: string | null = null;
    const at = (e: Pick<PointerEvent, "target" | "clientX" | "clientY">, deep: boolean, track = false): ElementRef | null => {
      // Move picks pages, not what is on them (⌘ still reaches in).
      if (view.getState().tool === "move" && !deep) return null;
      const t = e.target as Element | null;
      // A resize edge lies half over the element: what is under it is still what was pointed at.
      if (!t?.closest?.(".ed-frame, .ed-resize, .ed-spacing") || root.dataset.space !== undefined || root.dataset.panning !== undefined) return null;
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      const wx = (e.clientX - r.left - x) / zoom;
      const wy = (e.clientY - r.top - y) / zoom;
      const fs = framesRef.current;
      for (let k = fs.length - 1; k >= 0; k--) {
        const f = fs[k]!;
        if (f.draft || !f.src || wx < f.x || wy < f.y || wx >= f.x + f.w || wy >= f.y + f.h) continue;
        // A frame drawn as a picture (zoomed under 40%, lod.ts) is the screen, not its elements: no hover, press or
        // enter there, so the canvas selects the screen and a double-click focuses it (E04 FR-1, #1770).
        if (!frameDrawnLive(root, f.id)) {
          if (track) inFrame = null;
          return null;
        }
        if (track) {
          retry.current(f.id, f.id !== inFrame);
          inFrame = f.id;
        }
        const tree = trees.current.get(f.id)?.tree;
        return tree ? hitIn(f.id, tree, wx - f.x, wy - f.y, deep) : null;
      }
      if (track) inFrame = null;
      return null;
    };
    /** The element at a point of a frame's tree (in the frame's px), as a press or hover there sees it. */
    const hitIn = (frameId: string, tree: BoxTree, fx: number, fy: number, deep: boolean): ElementRef | null => {
      const hit = hitTest(tree, fx, fy, deep);
      if (!hit) return null;
      const inside = boundary.getState().inside;
      // C07 (#1413): a plain press inside an HTML/CSS shared section selects the section (its root, chip
      // `<site-header>`), before the shell rule: a section on every page is a choice to edit, not the page's frame.
      const sec = !deep && !inside ? sectionHit(tree, hit.i, sectionsRef.current) : null;
      if (sec) return { ...refOf(frameId, tree, sec.i), section: sec.section.name };
      // SR-4: a plain press on the shell is a press on the screen (the canvas selects the frame); ⌘ reaches it.
      const shared = !inside && shellCache.has(tree, hit.i);
      if (shared && !deep) return null;
      const ref = refOf(frameId, tree, hit.i);
      // OV-10: inside a component, hover and selection stay within the instance.
      return confine(inside, shared ? { ...ref, shared: true } : ref);
    };
    pressAgain.current = (press, tree) => hitIn(press.frameId, tree, press.x, press.y, press.deep);
    let last: { frameId: string; i: number } | null = null;
    let lastMove: PointerEvent | null = null;
    /** Whether ⌘ (Ctrl) is down: from the last pointer move, and from the key itself when it changes with the pointer still. */
    let deep = false;
    const onMove = (e: PointerEvent) => {
      if (store.getState().interact) {
        // OV-14: no hover in Interact, but a ⌘-held pointer keeps the frame's boxes fresh for the ⌘-click.
        if (e.metaKey || e.ctrlKey) at(e, true, true);
        return;
      }
      lastMove = e;
      deep = e.metaKey || e.ctrlKey;
      const hit = at(e, deep, true);
      const cur = store.getState().hover;
      if (!hit) {
        last = null;
        if (cur) store.getState().setHover(null);
        return;
      }
      if (cur && last && cur.frameId === hit.frameId && cur.src === hit.src && cur.nth === hit.nth) return;
      last = { frameId: hit.frameId, i: hit.nth };
      store.getState().setHover(hit);
    };
    rehover.current = () => {
      if (!lastMove || store.getState().interact) return;
      const hit = at(lastMove, deep);
      last = null;
      store.getState().setHover(hit);
    };
    // Pressing or releasing ⌘ (Ctrl) with the pointer still hit-tests again: the outline goes deep, or back out.
    const onModifier = (e: KeyboardEvent) => {
      if (e.key !== "Meta" && e.key !== "Control") return;
      const now = e.metaKey || e.ctrlKey;
      // OV-14: in Interact, ⌘ held shields the frames again, so a ⌘-click reaches the canvas and selects.
      if (now) root.dataset.cmd = "";
      else delete root.dataset.cmd;
      if (now === deep) return;
      deep = now;
      rehover.current();
    };
    const onLeave = () => {
      last = null;
      lastMove = null;
      inFrame = null;
      store.getState().setHover(null);
    };
    /** The press `e` as one to press again on newer boxes; null on a frame that isn't drawn live. */
    const pressAt = (e: PointerEvent, ref: ElementRef | null, deepAt: boolean): PendingPress | null => {
      const id = (e.target as Element).closest<HTMLElement>("[data-frame]")?.dataset.frame;
      const f = framesRef.current.find((x) => x.id === id);
      if (!f?.src || f.draft || !frameDrawnLive(root, f.id)) return null;
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      return { frameId: f.id, x: (e.clientX - r.left - x) / zoom - f.x, y: (e.clientY - r.top - y) / zoom - f.y, deep: deepAt, ref, answered: false };
    };
    const onDown = (e: PointerEvent) => {
      pressed.current = null;
      if (restore.current) {
        // The person went on without the element that is gone: a reload of the editor must not pick it again either.
        restore.current = null;
        try {
          localStorage.removeItem("inspa:last-selection");
        } catch {
          // Private window: nothing was kept.
        }
      }
      // OV-14: a press on the canvas takes the keyboard back from an app frame (V works again).
      if (store.getState().interact && document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
      if ((e.button ?? 0) !== 0 || (store.getState().interact && !(e.metaKey || e.ctrlKey))) return;
      if (view.getState().historyViewing) return;
      const t = e.target as Element | null;
      if (!t?.closest?.(".ed-frame")) return;
      const hit = at(e, e.metaKey || e.ctrlKey);
      if (!hit && boundary.getState().inside?.frameId === (t.closest<HTMLElement>("[data-frame]")?.dataset.frame ?? null)) {
        // Inside a component, a press outside the instance on its frame keeps the selection there (Esc leaves).
        markHandled(e);
        return;
      }
      const p = e.shiftKey || view.getState().tool === "move" ? null : pressAt(e, hit, e.metaKey || e.ctrlKey);
      // A press on a frame where no element is: the canvas selects the frame, and no element stays selected.
      if (!hit) store.getState().select(null);
      else markHandled(e);
      if (marqueeArmed.current) pendingSelect.current = { hit, add: e.shiftKey, press: p };
      else press(hit, e.shiftKey, p);
      if (view.getState().tool === "comment" && view.getState().draw === null) {
        const frame = framesRef.current.find((f) => f.id === t.closest<HTMLElement>("[data-frame]")?.dataset.frame);
        // The comment's box has the keyboard from here on: the rest of this press must not move it to the canvas.
        if (hit || frame) root.addEventListener("mousedown", (m) => m.preventDefault(), { capture: true, once: true });
        if (hit) view.getState().openComment(commentTargetOf({ els: [hit] }));
        else if (frame) view.getState().openComment(commentTargetOf({ frame: { id: frame.id, name: frame.name } }));
      }
    };
    root.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("pointerleave", onLeave);
    root.addEventListener("pointerdown", onDown, true);
    // A double-click on the selection: on text it edits the text (OV-9); on a component instance that isn't text it
    // enters it (OV-10; not in Simple, not on a header: that renames).
    // Answers what it opened. `was`: what the same double-click opened already, on older boxes.
    const openDouble = (e: MouseEvent, was: ElementRef | null): ElementRef | null => {
      if (view.getState().tool !== "edit") return was;
      const sel = store.getState().selection;
      const t = e.target as Element | null;
      if (!t?.closest?.(".ed-frame, .ed-resize, .ed-spacing") || sel.length !== 1) return was;
      const isSel = (h: ElementRef | null): h is ElementRef => !!h && h.frameId === sel[0]!.frameId && h.src === sel[0]!.src && h.nth === sel[0]!.nth;
      const hit = at(e, false);
      // OV-9 wins the double-click on text (#561's precedence): the text under the pointer is edited in place even when
      // it sits inside the component instance the first click selected (a page title inside its PageHeader).
      // Text is a leaf: nothing inside it to step into (a component's own leaf, like a StatusPill's span, counts too); the
      // host's readText then says whether its words can be typed in place.
      const text = at(e, true);
      const tree = text ? trees.current.get(text.frameId)?.tree : undefined;
      const node =
        text && tree?.nodes.find((n) => n.box.src === text.src && n.box.x === text.box.x && n.box.y === text.box.y && n.box.width === text.box.width);
      if (text && tree && node && !node.children.length && !SHAPES.test(node.box.tag) && (isSel(hit) || isSel(text))) {
        if (was && sameElement(was, text)) return was;
        markHandled(e);
        if (!isSel(text)) store.getState().select(text);
        // Words passed in as a prop (`<h1>{title}</h1>`) are written where the instance is used: the call site of the
        // instance the leaf belongs to tells the host which one.
        let usage = text.usage;
        for (let n: typeof node | null = node; !usage && n && n.box.component === node.box.component; n = n.parent === null ? null : tree.nodes[n.parent]!)
          usage = n.box.usage;
        directRef.current.editText(text.frameId, text.src, usage);
        return text;
      }
      if (!isSel(hit) || viewSimple.current || !canEnter(sel[0])) return was;
      markHandled(e);
      boundary.getState().enter(sel[0]!);
      return sel[0]!;
    };
    doubleAgain.current = openDouble;
    const onDouble = (e: MouseEvent) => {
      const press = pressed.current;
      const on = openDouble(e, null);
      if (press) press.double = { e, on };
    };
    root.addEventListener("dblclick", onDouble);
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    const onBlur = () => delete root.dataset.cmd;
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("pointerdown", onDown, true);
      root.removeEventListener("dblclick", onDouble);
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
    };
  }, [view, store, boundary, shellCache, press]);

  const activeSel = selection.length > 0 ? selection : ringState === "closing" ? closingSel : [];
  const multi = activeSel.length > 1;
  const first = activeSel[0];
  // Matching count for "Like this · n" and the tab badge (same src + usage as LikeRings).
  const firstTree = first ? trees.current.get(first.frameId)?.tree : undefined;
  const likeMatches = useMemo(() => {
    if (!first || multi || !firstTree) return [] as ElementRef[];
    return firstTree.nodes
      .filter((n) => n.box.src === first.src && (n.box.usage ?? "") === (first.usage ?? ""))
      .map((n) => refOf(first.frameId, firstTree, n.i));
  }, [first, multi, firstTree]);
  const showInLayers = useCallback(() => undefined, []);
  const canShow = false;
  const chipLocked = !!first && isLocked(locks, first.src, commands.lockKeyOf);
  const chipInside = !!inside && !simple && !!first && !multi && first.frameId === inside.frameId && first.src === inside.src && first.nth === inside.nth;
  const doneTextEdit = useCallback(() => {
    if (!first) return;
    bridges.current.get(first.frameId)?.bridge.post({ type: "inspa:text-commit-request" as never, version: PROTOCOL_VERSION } as never);
    const frameEl = [...(layer.current?.parentElement?.querySelectorAll<HTMLElement>("[data-frame]") ?? [])].find((f) => f.dataset.frame === first.frameId);
    const iframe = frameEl?.querySelector("iframe");
    iframe?.blur();
  }, [first]);
  return (
    <>
      <div ref={layer} className="ed-ov" aria-hidden="true" data-testid="editor-overlay">
        <div className="k-hover ed-ov-at" data-testid="editor-hover" hidden />
        <div className="k-next ed-ov-at" data-testid="editor-next-ring" data-state="closed" hidden />
        {activeSel.length > 0 && (
          <div
            key="sel-ring"
            className="k-sel ed-ov-at"
            data-testid="editor-sel"
            data-name={first!.name}
            data-glide="sel-ring"
            data-state={ringState}
            data-count={likeAll ? likeAll.count : activeSel.length}
            data-editing={typing ? "" : undefined}
          >
            {!multi && !typing && unsized !== elementKey(first!) && (
              <>
                <i />
                <i />
                <i />
                <i />
              </>
            )}
          </div>
        )}
        {multi &&
          activeSel.map((e, i) => (
            <div key={elementKey(e)} className="k-sel k-sel--multi ed-ov-at ed-sel-member" data-testid="editor-sel-bounds" data-member={i} />
          ))}
        <BoundaryMark inside={simple ? null : inside} />
        <Measure treeOf={treeOf} />
        <LikeRings treeOf={treeOf} marquee={marqueePreview} />
        {!typing && !commenting && (
          <>
            <SpacingHandles treeOf={treeOf} />
            <ResizeHandles />
            <ReorderDrag store={store} treeOf={treeOf} bridgeOf={bridgeOf} notify={notify} />
          </>
        )}
        <ElementMarquee
          store={store}
          treeOf={treeOf}
          refOf={refOf}
          onPreview={setMarqueePreview}
          onCommitRect={(r) => {
            marqueeRectRef.current = r;
          }}
          onArm={(armed) => {
            marqueeArmed.current = armed;
            pendingSelect.current = null;
          }}
          onRelease={(moved) => {
            const p = pendingSelect.current;
            marqueeArmed.current = false;
            pendingSelect.current = null;
            if (p && !moved) press(p.hit, p.add, p.press);
          }}
        />
        {activeSel.length > 0 &&
          (typing || finding ? (
            // One chip from "Finding the text…" to "Editing text": its label crossfades (OV-3) instead of remounting.
            <SelectionChip
              key="typing"
              className="k-selchip ed-ov-at"
              text={typing ? EDITING_TEXT_CHIP : FINDING_TEXT_CHIP}
              instant={reducedMotion}
              onShow={null}
              state={ringState}
            />
          ) : (
            <SelectionChip
              key={chipInside ? "inside" : "chip"}
              className={chipInside ? "k-selchip k-selchip--component ed-ov-at" : "k-selchip ed-ov-at"}
              text={chipInside ? insideChip(inside) : chipText(activeSel, likeAll?.count)}
              instant={reducedMotion}
              onShow={canShow ? showInLayers : null}
              state={ringState}
            />
          ))}
        {activeSel.length > 0 && !typing && chipLocked && !chipInside && (
          <span
            className="k-selchip k-selchip--lock ed-ov-at ed-sel-lock"
            data-testid="editor-lockchip"
            data-locked=""
            data-state={ringState === "closing" ? "closing" : undefined}
          >
            {lockChip()}
          </span>
        )}
      </div>
      {!commenting && (
        <SelectionBar
          store={store}
          frames={frames}
          commands={commands}
          locks={locks}
          parentOf={barParentOf}
          structure={directEdit.structure}
          typing={typing}
          root={barRoot}
          likeMatches={likeMatches}
          ringState={ringState}
          onDoneText={doneTextEdit}
        />
      )}
      {!interact && <SectionNote store={store} />}
      {notice && (
        <div
          className={`v-banner v-banner--quiet ed-edit-notice${notice.failed ? " ed-edit-notice--failed" : ""}`}
          role={notice.failed ? "alert" : "status"}
          data-testid="editor-edit-notice"
          onPointerEnter={notice.offer ? () => noticeHold(null) : undefined}
          onPointerLeave={notice.offer ? () => noticeHold(4000) : undefined}
          onFocus={notice.offer ? () => noticeHold(null) : undefined}
          onBlur={notice.offer ? () => noticeHold(4000) : undefined}
        >
          <span className="ed-edit-notice__text">{notice.text}</span>
          {notice.offer && (
            <button
              type="button"
              data-testid="editor-edit-notice-offer"
              onClick={() => {
                const offer = notice.offer!;
                noticeHold(null);
                void offer.run().then(
                  (text) => notify(text),
                  (e: unknown) => notify(e instanceof Error ? e.message : String(e), true),
                );
              }}
            >
              {notice.offer.label}
            </button>
          )}
        </div>
      )}
      <div ref={live} className="ed-ov-live" role="status" aria-live="polite" data-testid="editor-overlay-live" />
    </>
  );
}

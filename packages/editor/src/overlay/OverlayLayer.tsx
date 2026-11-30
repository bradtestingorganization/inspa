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
import { PROTOCOL_VERSION, type MarkBox } from "@inspa/protocol";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import { linkOverlay } from "../layers/overlayLink.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { BoundaryMark } from "./Boundary.js";
import { boundaryAnnounce, boundaryOf, canEnter, confine, insideChip } from "./boundary-geometry.js";
import { createBridge, frameOrigin, type Bridge } from "./bridge.js";
import { type NoticeOffer, useOverlayCommands } from "./commands.js";
import { buildTree, chipPlacement, EMPTY_TREE, hitTest, isInstance, nameOf, type BoxTree } from "./hit.js";
import {
  announceText,
  chipText,
  createOverlayStore,
  elementKey,
  markHandled,
  OverlayContext,
  useOverlay,
  type ElementRef,
  type OverlayStore,
} from "./selection.js";
import { HoverLockChip, LockGlyph } from "./LockMark.js";
import { Measure } from "./Measure.js";
import { ElementMarquee } from "./ElementMarquee.js";
import { ReorderDrag } from "./ReorderDrag.js";
import { ResizeHandles } from "./ResizeHandles.js";
import { SpacingHandles } from "./SpacingHandles.js";
import { Sketch } from "./Sketch.js";
import { SelectionChip } from "./SelectionChip.js";
import { panelLink } from "../panels/panelLink.js";
import { ElementBar } from "./ElementBar.js";
import { registerLockAnnouncer } from "./frame-lock.js";
import { isLocked, lockAnnounce, lockChip } from "./locks.js";
import { useBoundaryKeys } from "./useBoundaryKeys.js";
import { INTERACT_BANNER, interactMessage, useInteractAttr } from "./interact.js";
import { useOverlayKeys } from "./useOverlayKeys.js";
import { useLockKeys, useLocks } from "./useLockKeys.js";
import { useDirectEdit } from "./useDirectEdit.js";
import { EDITING_TEXT_CHIP, textEditingOf } from "./text-editing.js";
import { useStore } from "zustand";
import { selectFrame, useFramesStore } from "../frames/facts.js";
import { frameWords } from "./announce.js";

/** A frame's boxes are asked again when the pointer comes into it, unless they were asked this recently. */
const ENTER_MS = 100;
/** And while the pointer is over it, at most this often. */
const STALE_MS = 1000;
/** The selection glides from the last one for this long (--dur-2), then follows the camera directly again. */
const GLIDE_MS = 160;

interface FrameBoxes {
  tree: BoxTree;
  asked: number;
}

function refOf(frameId: string, tree: BoxTree, i: number): ElementRef {
  const n = tree.nodes[i]!;
  const b = n.box;
  let nth = 0;
  for (let k = 0; k < i; k++) if (tree.nodes[k]!.box.src === b.src) nth++;
  return {
    frameId,
    src: b.src,
    nth,
    box: { x: b.x, y: b.y, width: b.width, height: b.height },
    name: nameOf(tree, n),
    isComponent: isInstance(tree, n),
    ...(b.usage ? { usage: b.usage } : {}),
  };
}

/** The same element in a new tree (after a hot update or a reload): the `nth` element written at its source. */
function findAgain(tree: BoxTree, e: ElementRef): ElementRef | null {
  let nth = 0;
  for (const n of tree.nodes) {
    if (n.box.src !== e.src) continue;
    if (nth === e.nth) return refOf(e.frameId, tree, n.i);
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
  const simple = useView((s) => s.depth === "simple");
  const framesStore = useFramesStore();
  const viewSimple = useRef(simple);
  viewSimple.current = simple;
  const selection = useOverlay((s) => s.selection);
  const interact = useOverlay((s) => s.interact);
  const unsized = useOverlay((s) => s.unsized);
  // OV-10: the entered component instance, if any (its own store; ↵ enters, Esc leaves, double-click enters).
  const boundary = boundaryOf(store);
  const inside = useStore(boundary, (s) => s.inside);
  useBoundaryKeys(store, boundary, simple);
  // OV-9: while text is being typed into, no handles and the chip says "Editing text".
  const typing = useStore(textEditingOf(store), (s) => s.editing) !== null;
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLDivElement>(null);
  // OV-11: the host's locks (from agents), L toggles the selection's, and the live region says so.
  const commands = useOverlayCommands();
  const locks = useLocks(commands);
  const locksRef = useRef({ locks, keyOf: commands.lockKeyOf });
  locksRef.current = { locks, keyOf: commands.lockKeyOf };
  const [announceLock] = useState(() => (text: string) => {
    if (live.current) live.current.textContent = text;
  });
  useLockKeys(store, commands, locks, announceLock);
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
  const trees = useRef(new Map<string, FrameBoxes>());
  const [treeOf] = useState(() => (id: string) => trees.current.get(id)?.tree);
  const bridges = useRef(new Map<string, { src: string; bridge: Bridge }>());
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
    }),
    [boundary],
  );
  useOverlayKeys(store, keyDeps);
  useInteractAttr(
    store,
    useCallback(() => layer.current?.parentElement, []),
  );

  // Drawing: everything is placed from the camera, outside React, once per animation frame at most.
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    let raf = 0;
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
    const draw = () => {
      raf = 0;
      const s = store.getState();
      const hover = el.querySelector<HTMLElement>("[data-testid=editor-hover]")!;
      const hr = s.hover && !s.interact ? toScreen(s.hover.frameId, s.hover.box) : null;
      hover.hidden = !hr;
      if (hr) {
        place(hover, hr);
        hover.dataset.name = s.hover!.name;
      }
      // OV-11: a locked element's hover is grey, with its lock chip (unless the selection's own chip is on it).
      const { locks: lk, keyOf } = locksRef.current;
      const hoverLocked = !!hr && isLocked(lk, s.hover!.src, keyOf);
      hover.classList.toggle("k-hover--lock", hoverLocked);
      const lockChipEl = el.querySelector<HTMLElement>("[data-testid=editor-lockchip-hover]");
      if (lockChipEl) {
        const onSel =
          hoverLocked &&
          s.selection.length > 0 &&
          s.selection[0]!.frameId === s.hover!.frameId &&
          s.selection[0]!.src === s.hover!.src &&
          s.selection[0]!.nth === s.hover!.nth;
        // The chip is display: inline-flex, which [hidden] alone would not hide.
        lockChipEl.hidden = !hoverLocked || onSel;
        lockChipEl.style.display = lockChipEl.hidden ? "none" : "";
        if (hr && hoverLocked && !onSel) {
          const label = lockChipEl.querySelector<HTMLElement>(".k-label");
          if (label) label.textContent = lockChip(s.hover!.name);
          const p = chipPlacement(hr, lockChipEl.offsetHeight || 20);
          lockChipEl.style.transform = `translate(${hr.x}px, ${p.y}px)`;
        }
      }
      const boxes = el.querySelectorAll<HTMLElement>("[data-testid=editor-sel]");
      let first: { x: number; y: number; width: number; height: number } | null = null;
      s.selection.forEach((e, i) => {
        const r = toScreen(e.frameId, e.box);
        const node = boxes[i];
        if (!node || !r) return;
        place(node, r);
        if (i === 0) first = r;
      });
      // OV-4: the selection's shared bounds, one quiet box round all of it.
      const bounds = el.querySelector<HTMLElement>("[data-testid=editor-sel-bounds]");
      if (bounds && s.selection.length > 1) {
        const rs = s.selection.map((e) => toScreen(e.frameId, e.box)).filter((r): r is NonNullable<typeof r> => !!r);
        if (rs.length) {
          const x1 = Math.min(...rs.map((r) => r.x));
          const y1 = Math.min(...rs.map((r) => r.y));
          place(bounds, { x: x1, y: y1, width: Math.max(...rs.map((r) => r.x + r.width)) - x1, height: Math.max(...rs.map((r) => r.y + r.height)) - y1 });
        }
      }
      const chip = el.querySelector<HTMLElement>("[data-testid=editor-selchip]");
      if (chip && first) {
        const r = first as { x: number; y: number; width: number; height: number };
        const p = chipPlacement(r, chip.offsetHeight || 20);
        chip.style.transform = `translate(${r.x}px, ${p.y}px)`;
        if (p.below) chip.dataset.below = "";
        else delete chip.dataset.below;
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
      schedule.current = () => {};
    };
  }, [view, store, boundary]);
  useEffect(() => {
    schedule.current();
  }, [locks, typing]);

  // A selection that follows another glides there (data-glide, --dur-2); from nothing it appears at once.
  const prevSel = useRef<readonly ElementRef[]>([]);
  useEffect(() => {
    const el = layer.current;
    const was = prevSel.current;
    prevSel.current = selection;
    if (!el || !was.length || !selection.length || view.getState().reducedMotion) return;
    const nodes = [...el.querySelectorAll<HTMLElement>("[data-testid=editor-sel], [data-testid=editor-selchip]")];
    for (const n of nodes) n.dataset.glide = "";
    const t = setTimeout(() => nodes.forEach((n) => delete n.dataset.glide), GLIDE_MS);
    return () => clearTimeout(t);
  }, [selection, view]);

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
      const likeThis = first && tree ? tree.nodes.reduce((n, x) => (x.box.src === first.src ? n + 1 : n), 0) : 0;
      // "md, light": the frame's size and theme, in the words its header chips use (announce.ts).
      const facts = framesStore.getState();
      const words = frame ? frameWords(frame, selectFrame(facts, frame.id), facts.viewports, viewSimple.current) : [];
      node.textContent = gone ? "The selected element is gone after a reload. Selection cleared." : announceText(s.selection, frame?.name, likeThis, words);
      lost.current = false;
    });
  }, [store, framesStore]);
  useEffect(() => {
    const node = live.current;
    if (!node) return;
    return boundary.subscribe((b, prev) => {
      if (b.inside !== prev.inside) node.textContent = boundaryAnnounce(b.inside, prev.inside);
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
      void b.bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes").then((m) => {
        if (!m) return;
        const tree = buildTree(m.boxes as MarkBox[]);
        trees.current.set(id, { tree, asked: entry.asked });
        el.dataset.boxes = String([...trees.current.values()].reduce((n, t) => n + t.tree.nodes.length, 0));
        // OV-2: the selection survives a hot reload by source location; if the element is gone, it clears.
        const s = store.getState();
        const want = restore.current;
        if (want && want.frameId === id && !s.selection.length) {
          const found = findAgain(tree, { ...want, box: { x: 0, y: 0, width: 0, height: 0 }, name: "", isComponent: false });
          if (found) {
            restore.current = null;
            s.setSelection([found]);
          }
        }
        if (s.selection.length && s.selection[0]!.frameId === id) {
          const again = s.selection.map((e) => findAgain(tree, e)).filter((e): e is ElementRef => !!e);
          if (!again.length) lost.current = true;
          store.setState({ selection: again });
        }
        schedule.current();
        rehover.current();
      });
    };
    const keep = new Set<string>();
    for (const f of frames) {
      if (f.draft || !f.src) continue;
      keep.add(f.id);
      const had = bridges.current.get(f.id);
      if (had?.src === f.src) continue;
      had?.bridge.close();
      const origin = frameOrigin(f.src, location.href);
      if (!origin) continue;
      const bridge = createBridge(window, () => iframeOf(f.id)?.contentWindow, origin);
      // Used on (IN-11): the page's srcs, which the overlay posts from an `inspa:note-markers` on (none to draw here).
      const askSrcs = () => bridge.post({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [] });
      bridge.onMessage((m) => {
        directRef.current.onFrameMessage(f.id, m);
        if (m.type === "inspa:page-srcs") store.setState((s) => ({ srcs: { ...s.srcs, [f.id]: m.srcs } }));
        if (m.type === "inspa:ready") askSrcs();
        if (m.type === "inspa:ready" || m.type === "inspa:source" || m.type === "inspa:hot-update") refresh(f.id);
        // OV-14: V and ⌘-click while the app's frame has the keyboard, forwarded by the in-frame overlay.
        const act = interactMessage(m, store.getState().interact);
        if (act && "interact" in act) store.getState().setInteract(false);
        else if (act) {
          const { x, y, add } = act.select;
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
      if (!frames.some((f) => f.id === id)) store.setState((s) => ({ srcs: Object.fromEntries(Object.entries(s.srcs).filter(([k]) => k !== id)) }));
    }
    // A frame's load (capture: load does not bubble) means a new page: ask for its boxes.
    const onLoad = (e: Event) => {
      const id = (e.target as Element | null)?.closest?.<HTMLElement>("[data-frame]")?.dataset.frame;
      if (id && e.target instanceof HTMLIFrameElement) refresh(id);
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

  // The Layers panel (PN-4) selects and hovers through this store, and finds an element's box in these trees.
  useEffect(
    () =>
      linkOverlay(view, {
        store,
        resolve: (frameId, src, nth) => {
          const tree = trees.current.get(frameId)?.tree;
          return tree ? findAgain(tree, { frameId, src, nth, box: { x: 0, y: 0, width: 0, height: 0 }, name: "", isComponent: false }) : null;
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
      const t = e.target as Element | null;
      if (!t?.closest?.(".ed-frame") || root.dataset.space !== undefined || root.dataset.panning !== undefined) return null;
      const r = root.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      const wx = (e.clientX - r.left - x) / zoom;
      const wy = (e.clientY - r.top - y) / zoom;
      const fs = framesRef.current;
      for (let k = fs.length - 1; k >= 0; k--) {
        const f = fs[k]!;
        if (f.draft || !f.src || wx < f.x || wy < f.y || wx >= f.x + f.w || wy >= f.y + f.h) continue;
        if (track) {
          retry.current(f.id, f.id !== inFrame);
          inFrame = f.id;
        }
        const tree = trees.current.get(f.id)?.tree;
        const hit = tree && hitTest(tree, wx - f.x, wy - f.y, deep);
        // OV-10: inside a component, hover and selection stay within the instance.
        return hit ? confine(boundary.getState().inside, refOf(f.id, tree, hit.i)) : null;
      }
      if (track) inFrame = null;
      return null;
    };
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
    const onDown = (e: PointerEvent) => {
      // OV-14: a press on the canvas takes the keyboard back from an app frame (V works again).
      if (store.getState().interact && document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
      if ((e.button ?? 0) !== 0 || (store.getState().interact && !(e.metaKey || e.ctrlKey))) return;
      const t = e.target as Element | null;
      if (!t?.closest?.(".ed-frame")) return;
      const hit = at(e, e.metaKey || e.ctrlKey);
      if (!hit && boundary.getState().inside?.frameId === (t.closest<HTMLElement>("[data-frame]")?.dataset.frame ?? null)) {
        // Inside a component, a press outside the instance on its frame keeps the selection there (Esc leaves).
        markHandled(e);
        return;
      }
      if (!hit) {
        // A press on a frame where no element is: the canvas selects the frame, and no element stays selected.
        store.getState().select(null);
        return;
      }
      markHandled(e);
      store.getState().select(hit, e.shiftKey);
    };
    root.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("pointerleave", onLeave);
    root.addEventListener("pointerdown", onDown, true);
    // A double-click on the selection: on text it edits the text (OV-9); on a component instance that isn't text it
    // enters it (OV-10; not in Simple, not on a header: that renames).
    const onDouble = (e: MouseEvent) => {
      if (store.getState().interact) return;
      const sel = store.getState().selection;
      const t = e.target as Element | null;
      if (!t?.closest?.(".ed-frame") || sel.length !== 1) return;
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
      if (text && tree && node && !node.children.length && (isSel(hit) || isSel(text))) {
        markHandled(e);
        if (!isSel(text)) store.getState().select(text);
        // Words passed in as a prop (`<h1>{title}</h1>`) are written where the instance is used: the call site of the
        // instance the leaf belongs to tells the host which one.
        let usage = text.usage;
        for (let n: typeof node | null = node; !usage && n && n.box.component === node.box.component; n = n.parent === null ? null : tree.nodes[n.parent]!)
          usage = n.box.usage;
        directRef.current.editText(text.frameId, text.src, usage);
        return;
      }
      if (!isSel(hit)) return;
      if (viewSimple.current || !canEnter(sel[0])) return;
      markHandled(e);
      boundary.getState().enter(sel[0]!);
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
  }, [view, store, boundary]);

  const multi = selection.length > 1;
  const first = selection[0];
  const reducedMotion = useView((s) => s.reducedMotion);
  // OV-3 "Click: shows it in Layers": the rail's Layers panel opens to the selection. Not in Simple, which has no Layers.
  const showInLayers = useCallback(() => panelLink(view)?.getState().setOpen("layers"), [view]);
  const canShow = !simple && !!panelLink(view);
  const chipLocked = !!first && isLocked(locks, first.src, commands.lockKeyOf);
  const chipInside = !!inside && !simple && !!first && !multi && first.frameId === inside.frameId && first.src === inside.src && first.nth === inside.nth;
  return (
    <>
      <div ref={layer} className="ed-ov" aria-hidden="true" data-testid="editor-overlay">
        <div className="k-hover ed-ov-at" data-testid="editor-hover" hidden />
        {selection.map((e, i) => (
          <div key={multi ? `${e.src}#${e.nth}` : "primary"} className="k-sel ed-ov-at" data-testid="editor-sel" data-name={e.name}>
            {!multi && i === 0 && !typing && unsized !== elementKey(e) && (
              <>
                <i />
                <i />
                <i />
                <i />
              </>
            )}
          </div>
        ))}
        {multi && <div className="k-sel k-sel--multi ed-ov-at ed-sel-bounds" data-testid="editor-sel-bounds" />}
        <BoundaryMark inside={simple ? null : inside} />
        <HoverLockChip />
        <Measure treeOf={treeOf} />
        {!typing && (
          <>
            <SpacingHandles treeOf={treeOf} />
            <ResizeHandles />
            <ReorderDrag store={store} treeOf={treeOf} notify={notify} />
          </>
        )}
        <ElementMarquee store={store} treeOf={treeOf} refOf={refOf} />
        <Sketch store={store} treeOf={treeOf} />
        {selection.length > 0 &&
          (typing ? (
            <SelectionChip key="typing" className="k-selchip ed-ov-at" text={EDITING_TEXT_CHIP} instant={reducedMotion} onShow={null} />
          ) : chipLocked && !chipInside ? (
            <SelectionChip
              key="lock"
              className="k-selchip k-selchip--lock ed-ov-at"
              text={lockChip(multi ? chipText(selection, simple) : first!.name)}
              instant={reducedMotion}
              onShow={canShow ? showInLayers : null}
              locked
            >
              <LockGlyph />
            </SelectionChip>
          ) : (
            <SelectionChip
              key={chipInside ? "inside" : "chip"}
              className={chipInside ? "k-selchip k-selchip--component ed-ov-at" : "k-selchip ed-ov-at"}
              text={chipInside ? insideChip(inside) : chipText(selection, simple)}
              instant={reducedMotion}
              onShow={canShow ? showInLayers : null}
            />
          ))}
      </div>
      {interact && (
        <div className="v-banner v-banner--quiet ed-interact-banner" role="status" data-testid="editor-interact-banner">
          {INTERACT_BANNER}
          <button type="button" onClick={() => store.getState().setInteract(false)} data-testid="editor-interact-exit">
            Select · V
          </button>
        </div>
      )}
      <ElementBar
        store={store}
        commands={commands}
        edit={directEdit}
        locked={chipLocked}
        onLock={() =>
          first &&
          void commands.setLock?.(first.src, !chipLocked).then(
            () => announceLock(lockAnnounce(first.name, !chipLocked)),
            () => announceLock("Couldn't change the lock"),
          )
        }
      />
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

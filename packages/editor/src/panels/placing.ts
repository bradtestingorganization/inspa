/**
 * Putting a component on a page, three ways: drag it there; pick it and click the place; or, from the keyboard, walk the
 * places with the arrows. The host writes the JSX and its import as one step (`POST /api/insert`).
 *
 * The drag is made of pointer events, not the browser's own drag and drop: the desktop app's window keeps those for
 * files dropped on it, and a page never hears them there.
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/frameTree.js";
import { overlayLink } from "../layers/overlayLink.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { sceneDrop } from "../scene/sceneDrop.js";
import { useCommands, useDocApi, useViewApi } from "../stores.js";
import type { LibraryPart } from "../system/commands.js";
import { type ChosenLook, useLibraryApi } from "../system/libraryView.js";
import { cardProps, setProps, words } from "../system/model.js";
import type { PanelsApi } from "./commands.js";
import { boxTreeWhenThere, DRAG_SLOP, frameAt, landingPoint, slotsIn, spotFrom, toScreen, type DropSpot } from "./libraryDrag.js";
import { pulseInserted, startGhost, type Ghost, type GhostHost } from "./libraryGhost.js";

type InsertRequest = Parameters<NonNullable<PanelsApi["insertComponent"]>>[0];
type Where = InsertRequest["where"];

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What putting a part on a page sends: how it was last set, and its whole example when it has one. */
function asSet(c: LibraryPart, look: ChosenLook | undefined): Pick<InsertRequest, "component" | "props" | "children" | "part"> {
  const said = look?.words ?? (c.snippet ? undefined : (c.words ?? undefined));
  return {
    component: { name: c.name, file: c.file || c.from! },
    props: { ...(c.snippet ? {} : cardProps(c)), ...setProps(c, look) },
    ...(said ? { children: said } : {}),
    ...(c.snippet ? { part: c.id } : {}),
  };
}

const canvasEl = () => document.querySelector<HTMLElement>(".ed-canvas");
/** The canvas itself is at this point, not a panel or a button over it. */
const onCanvas = (x: number, y: number) => {
  const el = document.elementFromPoint(x, y);
  return !!el && !!canvasEl()?.contains(el) && !el.closest("button, a, input, [role='menu']");
};

export interface PlacingNote {
  text: string;
  err?: boolean;
}

export interface Placing {
  /** Whether components can go on a page at all: not for a reviewer, nor in a look at the past. */
  can: boolean;
  /** The part the ghost draws: the one in hand, or the one that may be next. */
  inHand: LibraryPart | null;
  /** The part that is waiting for a click on its place. */
  waiting: LibraryPart | null;
  /** The part whose place is picked with the arrow keys, and the name of that place. */
  walking: { part: LibraryPart; place: string; at: number } | null;
  note: PlacingNote | null;
  /** The pointer is on `c`: its ghost gets ready. */
  ready: (c: LibraryPart) => void;
  /** Pressed on `c`: moving on from there drags it. */
  press: (c: LibraryPart, e: ReactPointerEvent<HTMLElement>) => void;
  /** Whether the click that just came is the end of a drag. */
  dragged: () => boolean;
  /** "Put it on a page": a click on the page is the place, or with the keyboard the arrows pick it. */
  put: (c: LibraryPart, e: ReactMouseEvent<HTMLElement>) => void;
}

export function usePlacing(ghostEl: RefObject<HTMLElement | null>): Placing {
  const insert = useCommands().panels?.insertComponent;
  const view = useViewApi();
  const doc = useDocApi();
  const library = useLibraryApi();
  const [inHand, setInHand] = useState<LibraryPart | null>(null);
  const [waiting, setWaiting] = useState<{ c: LibraryPart; source: HTMLElement } | null>(null);
  const [note, setNote] = useState<PlacingNote | null>(null);
  const [walk, setWalk] = useState<{ c: LibraryPart; frame: Frame; slots: DropSpot[]; i: number; source: HTMLElement } | null>(null);
  const wasDragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const host = (): GhostHost | null => {
    const canvas = canvasEl();
    return (
      canvas && {
        canvas,
        frames: () => doc.getState().frames,
        camera: () => view.getState().camera,
        setCamera: (c) => view.getState().setCamera(c, "follow"),
        reduced: () => view.getState().reducedMotion,
        hold: (id) => view.getState().setDropping(id),
      }
    );
  };
  const lift = (source: HTMLElement, at: { x: number; y: number }): Ghost | null => {
    const h = host();
    return h && ghostEl.current ? startGhost(h, ghostEl.current, source, at) : null;
  };
  const pageAt = (x: number, y: number) => frameAt(doc.getState().frames, view.getState().camera, canvasEl()!.getBoundingClientRect(), x, y);
  /** The canvas takes the drop itself where no page is, and on a drawn frame, which wins over a page under it. */
  const isFree = (x: number, y: number) => {
    const s = sceneDrop();
    return !!s && (s.frameUnder(x, y) || !pageAt(x, y));
  };

  const selectWhenThere = (frameId: string, src: string, tries = 40) => {
    const link = overlayLink(view);
    const found = link?.resolve(frameId, src, 0);
    if (found) return link!.store.getState().select(found);
    if (tries > 0) setTimeout(() => selectWhenThere(frameId, src, tries - 1), 250);
  };
  /** It is in the code: the new layer is selected, and its outline pulses once. */
  const settled = (frame: Frame, src: string | undefined) => {
    const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
    const h = host();
    if (!src || !origin || !h) return;
    const b = createBridge(window, () => iframeOf(frame.id)?.contentWindow, origin);
    b.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src });
    b.close();
    void pulseInserted(h, frame, src);
    selectWhenThere(frame.id, src);
  };
  /** Writes the component at `spot`. */
  const commit = async (c: LibraryPart, spot: DropSpot, frame: Frame) => {
    const name = words(c.name);
    const put = (where: Where) => insert!({ target: spot.site, where, ...asSet(c, library.getState().chosen[c.id]) });
    try {
      // What can't hold anything has it beside it.
      const done = await put(spot.where).catch((e: unknown) =>
        spot.where === "inside" && /void|inside|can't hold|leaf/i.test(reasonOf(e)) ? put("after") : Promise.reject(e),
      );
      setNote({ text: `${name} is on the page` });
      settled(frame, done.src);
    } catch (e) {
      setNote({ text: `Couldn't add ${name}: ${reasonOf(e)}`, err: true });
    }
  };
  /** Lets go of the part in hand: it lands where the canvas was showing. */
  const drop = async (c: LibraryPart, ghost: Ghost, x: number, y: number) => {
    if (isFree(x, y)) {
      ghost.land({ x, y });
      view.getState().setDropping(null);
      sceneDrop()!.put({ name: c.name, props: cardProps(c) }, x, y);
      return;
    }
    const at = pageAt(x, y);
    const lit = ghost.spot();
    if (!at) {
      ghost.end();
      view.getState().setDropping(null);
      return setNote({ text: "Drop it on a page.", err: true });
    }
    ghost.land();
    setNote({ text: `Putting ${words(c.name)} on ${at.frame.name}…` });
    // Until it is written the page stays live, however far out the canvas is.
    view.getState().setDropping(at.frame.id);
    try {
      const tree = lit?.frameId === at.frame.id ? null : await boxTreeWhenThere(at.frame);
      const spot = tree ? spotFrom(tree, at.frame.id, at.x, at.y) : lit;
      if (!spot) return setNote({ text: `${at.frame.name} didn't say what is there. Try again once it has loaded.`, err: true });
      await commit(c, spot, at.frame);
    } finally {
      if (view.getState().dropping === at.frame.id) view.getState().setDropping(null);
    }
  };

  const press = (c: LibraryPart, e: ReactPointerEvent<HTMLElement>) => {
    wasDragged.current = false;
    // A finger scrolls the list; it can still pick a component and tap its place.
    if (!insert || e.button !== 0 || e.pointerType === "touch") return;
    const source = e.currentTarget;
    const from = { x: e.clientX, y: e.clientY };
    const { pointerId } = e;
    stop.current?.();
    setInHand(c);
    let ghost: Ghost | null = null;
    const move = (m: PointerEvent) => {
      if (m.pointerId !== pointerId) return;
      if (!ghost) {
        if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < DRAG_SLOP) return;
        ghost = lift(source, { x: m.clientX, y: m.clientY });
        if (!ghost) return finish();
        wasDragged.current = true;
        setNote(null);
        setWaiting(null);
        document.documentElement.setAttribute("data-lib-grab", "");
        try {
          // Every move comes here, also over a page that takes the pointer.
          source.setPointerCapture(pointerId);
        } catch {
          // The pointer is gone already: its last event follows.
        }
      }
      const over = onCanvas(m.clientX, m.clientY);
      ghost.move(m.clientX, m.clientY, over && isFree(m.clientX, m.clientY), over);
    };
    const up = (u: PointerEvent) => {
      if (u.pointerId !== pointerId) return;
      const held = ghost;
      ghost = null;
      if (held && onCanvas(u.clientX, u.clientY)) void drop(c, held, u.clientX, u.clientY);
      else back(held);
      finish();
    };
    const back = (held: Ghost | null) => {
      if (!held) return;
      held.end();
      view.getState().setDropping(null);
    };
    // Esc puts it back, and nothing lands.
    const esc = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !ghost) return;
      k.preventDefault();
      k.stopPropagation();
      finish();
    };
    const finish = () => {
      back(ghost);
      ghost = null;
      stop.current = null;
      document.documentElement.removeAttribute("data-lib-grab");
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", finish, true);
      window.removeEventListener("blur", finish);
      window.removeEventListener("keydown", esc, true);
    };
    stop.current = finish;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", finish, true);
    window.addEventListener("blur", finish);
    window.addEventListener("keydown", esc, true);
  };

  // Placing by click: the part follows the pointer over the canvas as a drag does, and the next click drops it. The
  // canvas sees none of that click, so it opens or selects nothing.
  useEffect(() => {
    const canvas = canvasEl();
    if (!waiting || !canvas || !insert) return;
    const { c, source } = waiting;
    let ghost: Ghost | null = null;
    canvas.setAttribute("data-lib-drag", "");
    const move = (e: PointerEvent) => {
      const over = onCanvas(e.clientX, e.clientY);
      if (over && !ghost) ghost = lift(source, { x: e.clientX, y: e.clientY });
      ghost?.move(e.clientX, e.clientY, over && isFree(e.clientX, e.clientY), over);
    };
    const click = (e: PointerEvent | MouseEvent) => {
      if (e.button !== 0 || !onCanvas(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== "click" || !(pageAt(e.clientX, e.clientY) || isFree(e.clientX, e.clientY))) return;
      const held = ghost ?? lift(source, { x: e.clientX, y: e.clientY });
      ghost = null;
      if (held) void drop(c, held, e.clientX, e.clientY);
      setWaiting(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setWaiting(null);
    };
    const presses = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"] as const;
    window.addEventListener("pointermove", move, true);
    for (const p of presses) window.addEventListener(p, click, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      for (const p of presses) window.removeEventListener(p, click, true);
      window.removeEventListener("keydown", esc, true);
      canvas.removeAttribute("data-lib-drag");
      if (!ghost) return;
      ghost.end();
      view.getState().setDropping(null);
    };
  }, [waiting, view, insert, doc]);

  // V3-06 › Keys, Library drag's keyboard path: the slots of the selected element (else of the selected page, else of the
  // page at the canvas's middle) show as the insertion line; ↑ ↓ (or ← →) pick one, Enter drops it there, Esc cancels.
  const startWalk = async (c: LibraryPart, source: HTMLElement) => {
    setNote(null);
    setWaiting(null);
    const sel = overlayLink(view)?.store.getState().selection[0];
    const { frames } = doc.getState();
    const middle = canvasEl()?.getBoundingClientRect();
    const frame =
      (sel && frames.find((f) => f.id === sel.frameId)) ||
      frames.find((f) => f.id === view.getState().selected && !f.draft && f.src) ||
      (middle ? pageAt(middle.left + middle.width / 2, middle.top + middle.height / 2)?.frame : undefined);
    if (!frame) return setNote({ text: "Select a page first, then pick where the component goes.", err: true });
    view.getState().setDropping(frame.id);
    const tree = await boxTreeWhenThere(frame);
    const slots = tree ? slotsIn(tree, frame.id, sel ? (sel.usage ?? sel.src) : null) : [];
    if (slots.length) return setWalk({ c, frame, slots, i: 0, source });
    view.getState().setDropping(null);
    setNote({ text: `${frame.name} didn't say what is there. Try again once it has loaded.`, err: true });
  };
  useEffect(() => {
    const canvas = canvasEl();
    if (!walk || !canvas) return;
    const { c, frame, slots, i, source } = walk;
    const slot = slots[i]!;
    // The slot, drawn as a drag draws it: the 2 px line (or the marker in an empty container).
    const lay = document.createElement("div");
    lay.className = "ed-ld";
    lay.setAttribute("aria-hidden", "true");
    lay.dataset.testid = "library-slot";
    const mark = document.createElement("div");
    mark.className = slot.line ? "ed-ld-line" : "ed-ld-mark";
    mark.setAttribute("data-on", "");
    lay.appendChild(mark);
    const { camera } = view.getState();
    const at = slot.line ?? { x: slot.marker!.x, y: slot.marker!.y, w: 0, h: 0 };
    const p = toScreen(frame, camera, canvas.getBoundingClientRect(), at.x, at.y);
    mark.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    if (slot.line) {
      mark.style.width = `${Math.max(2, slot.line.w * camera.zoom)}px`;
      mark.style.height = `${Math.max(2, slot.line.h * camera.zoom)}px`;
    }
    document.body.appendChild(lay);
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      if (!step && e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (step) return setWalk((k) => (k ? { ...k, i: (k.i + step + k.slots.length) % k.slots.length } : k));
      setWalk(null);
      if (e.key === "Escape") return view.getState().setDropping(null);
      const land = landingPoint(slot);
      const to = toScreen(frame, view.getState().camera, canvas.getBoundingClientRect(), land.x, land.y);
      lift(source, to)?.land(to);
      void commit(c, slot, frame).finally(() => view.getState().setDropping(null));
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      lay.remove();
    };
  }, [walk, view]);

  return {
    can: !!insert,
    inHand,
    waiting: waiting?.c ?? null,
    walking: walk && { part: walk.c, place: words(walk.slots[walk.i]!.name), at: walk.i },
    note,
    ready: (c) => {
      if (!stop.current && !waiting && !walk) setInHand(c);
    },
    press,
    dragged: () => wasDragged.current,
    put: (c, e) => {
      setInHand(c);
      setNote(null);
      // No pointer pressed it.
      if (e.detail === 0) return void startWalk(c, e.currentTarget);
      const source = e.currentTarget.closest("section")?.querySelector<HTMLElement>(".ed-as-pic") ?? e.currentTarget;
      setWaiting((was) => (was?.c.id === c.id ? null : { c, source }));
    },
  };
}

/**
 * Put a component on a page: the project's components as tiles, each drawn live. Drag one onto a page, or click it and
 * then the place it goes; with something picked already it goes inside that. Enter on a tile picks the place with the
 * arrow keys. The host writes the JSX and its import as one step (`POST /api/insert`).
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/frameTree.js";
import { overlayLink } from "../layers/overlayLink.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import type { ElementRef } from "../overlay/selection.js";
import { sceneDrop } from "../scene/sceneDrop.js";
import { useCommands, useDocApi, useViewApi } from "../stores.js";
import type { LibraryPart } from "../system/commands.js";
import { type ChosenLook, useLibrary, useLibraryApi, useLivePages } from "../system/libraryView.js";
import { setProps, usual, words } from "../system/model.js";
import { Previews, Tile } from "../system/Previews.js";
import type { LibComponent, PanelsApi } from "./commands.js";
import { useFrameBridge } from "./frameBridge.js";
import { boxTreeOf, CARD_MIME, frameAt, isWhole, landingPoint, slotsIn, spotIn, toScreen, type DropSpot } from "./libraryDrag.js";
import { hideNativeDragImage, pulseInserted, startGhost, type Ghost, type GhostHost } from "./libraryGhost.js";
import { Marked } from "./PanelParts.js";

type InsertRequest = Parameters<NonNullable<PanelsApi["insertComponent"]>>[0];

const NONE: readonly LibraryPart[] = [];
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The props a component can't do without (a choice's first value, a number, a placeholder), so a render or an insert never crashes. */
export function cardProps(c: Pick<LibComponent, "props">): Record<string, string | number> {
  const props: Record<string, string | number> = {};
  for (const p of c.props) {
    if (p.optional || p.default !== undefined || p.name === "children" || /^on[A-Z]/.test(p.name)) continue;
    if (p.values?.length) props[p.name] = p.values[0]!;
    else if (/^\s*number\s*$/.test(p.type)) props[p.name] = 1;
    else if (/string/.test(p.type)) props[p.name] = p.name;
  }
  return props;
}

/** What putting a part on a page sends: how it was last set, and its whole example when it has one. */
function asSet(c: LibraryPart, look: ChosenLook | undefined): Pick<InsertRequest, "component" | "props" | "children" | "part"> {
  const words = look?.words ?? (c.snippet ? undefined : (c.words ?? undefined));
  return {
    component: { name: c.name, file: c.file || c.from! },
    props: { ...(c.snippet ? {} : cardProps(c)), ...setProps(c, look) },
    ...(words ? { children: words } : {}),
    ...(c.snippet ? { part: c.id } : {}),
  };
}

export function InsertView({ query }: { query: string }) {
  const panels = useCommands().panels;
  const view = useViewApi();
  useLivePages();
  const { bridge } = useFrameBridge();
  const api = useLibraryApi();
  const parts = useLibrary((s) => s.data?.parts ?? NONE);
  const drawn = useLibrary((s) => s.drawn);
  const preview = useLibrary((s) => !!s.data?.preview);
  /** The parts that only make sense inside a page stay out; one nobody has drawn yet is drawn out of sight first. */
  const seen = (c: LibraryPart) => !preview || drawn[c.id] === "drawn";
  const ready = useLibrary((s) => !!s.data);
  const groups = useLibrary((s) => s.data?.groups);
  const chosen = useLibrary((s) => s.chosen);
  const at = useLibrary((s) => (s.at.at === "insert" ? s.at.id : undefined));
  const [placing, setPlacing] = useState<LibraryPart | null>(null);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  /** The part being dragged and its ghost's empty tile, where it is drawn too. */
  const [lifted, setLifted] = useState<{ c: LibraryPart; into: Element } | null>(null);

  // Insert: with an element selected the component goes inside it; with none, inside the next one picked on the
  // screen. A leaf (an image, a line of text) can't hold it, so it goes after that element instead. Esc cancels.
  const insertInto = (c: LibraryPart, el: ElementRef) => {
    const target = el.usage ?? el.src;
    const put = (where: "inside" | "after") => panels!.insertComponent!({ target, where, ...asSet(c, api.getState().chosen[c.id]) });
    put(isWhole(el.name.toLowerCase()) ? "after" : "inside")
      .catch((e: unknown) => (/void|inside|not allowed|can't hold|leaf/i.test(reasonOf(e)) ? put("after") : Promise.reject(e)))
      .then(
        (r) => {
          setNote({ text: `Added ${words(c.name)}` });
          bridge?.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: r.src });
          const f = doc.getState().frames.find((x) => x.id === el.frameId);
          if (f) void pulseInserted(ghostHost()!, f, r.src);
          selectWhenThere(el.frameId, r.src);
        },
        (e: unknown) => setNote({ text: `Couldn't add ${words(c.name)}: ${reasonOf(e)}`, err: true }),
      );
  };

  // Drag a card onto a frame: the canvas hears the drop (frames are shielded), and the spot is found in the frame.
  const doc = useDocApi();
  const draggingRef = useRef<LibraryPart | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  const ghostHost = (): GhostHost | null => {
    const canvas = document.querySelector<HTMLElement>(".ed-canvas");
    return canvas
      ? {
          canvas,
          frames: () => doc.getState().frames,
          camera: () => view.getState().camera,
          setCamera: (c) => view.getState().setCamera(c, "follow"),
          reduced: () => view.getState().reducedMotion,
        }
      : null;
  };
  /** Writes the component at `spot`, then selects the new layer in its frame and pulses its outline once. */
  const commit = (c: LibraryPart, spot: DropSpot, frame: Frame) => {
    const put = (where: "before" | "after" | "inside") =>
      panels!.insertComponent!({
        target: spot.site,
        where,
        ...asSet(c, api.getState().chosen[c.id]),
      });
    put(spot.where)
      .catch((err: unknown) => (spot.where === "inside" && /void|inside|can't hold|leaf/i.test(reasonOf(err)) ? put("after") : Promise.reject(err)))
      .then(
        (res) => {
          setNote({ text: `${words(c.name)} is on the page` });
          settled(frame, res.src);
        },
        (err: unknown) => setNote({ text: `Couldn't add ${words(c.name)}: ${reasonOf(err)}`, err: true }),
      );
  };
  /** Draws the part in its ghost too. */
  const lift = (c: LibraryPart) => {
    const into = document.querySelector(".ed-lg .ed-pv");
    if (into) setLifted({ c, into });
  };
  /** Lets go of the part in hand at a point: it lands where the canvas was showing. */
  const dropAt = (c: LibraryPart, x: number, y: number, onBlank: boolean) => {
    const ghost = ghostRef.current;
    ghostRef.current = null;
    if (onBlank) {
      // A component layer in the scene, with the same settle as any drop.
      ghost?.land({ x, y });
      sceneDrop()?.put({ name: c.name, props: cardProps(c) }, x, y);
      return;
    }
    const canvas = document.querySelector<HTMLElement>(".ed-canvas")!;
    const at = frameAt(doc.getState().frames, view.getState().camera, canvas.getBoundingClientRect(), x, y);
    const lit = ghost?.spot();
    ghost?.land();
    if (!at) return setNote({ text: "Drop it on a screen.", err: true });
    // The spot the canvas was showing is the one that lands; the screen is asked again only if it hadn't answered.
    void (lit && lit.frameId === at.frame.id ? Promise.resolve(lit) : spotIn(at.frame, at.x, at.y)).then((spot) => {
      if (!spot) return setNote({ text: "That screen didn't say what is there.", err: true });
      commit(c, spot, at.frame);
    });
  };
  // Placing by click: the part follows the pointer over the canvas as a drag does, and the next click drops it. The
  // canvas sees none of that click, so it opens or selects nothing.
  useEffect(() => {
    const canvas = document.querySelector<HTMLElement>(".ed-canvas");
    if (!placing || !canvas || !panels?.insertComponent) return;
    const c = placing;
    const onCanvas = (e: MouseEvent) => canvas.contains(e.target as Node) && !(e.target as Element).closest("button, a, input, [role='menu']");
    const move = (e: PointerEvent) => {
      const over = onCanvas(e);
      const card = list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(c.id)}"]`);
      const host = ghostHost();
      if (over && !ghostRef.current && card && host) {
        const r = card.getBoundingClientRect();
        // It hangs below the pointer, so the line that says where it lands stays in sight.
        ghostRef.current = startGhost(host, card, { x: r.left - 14, y: r.top - 14 });
        lift(c);
      }
      ghostRef.current?.move(e.clientX, e.clientY, false, over);
    };
    const press = (e: PointerEvent | MouseEvent) => {
      if (e.button !== 0 || !onCanvas(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== "click" || !frameAt(doc.getState().frames, view.getState().camera, canvas.getBoundingClientRect(), e.clientX, e.clientY)) return;
      dropAt(c, e.clientX, e.clientY, false);
      setPlacing(null);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setPlacing(null);
    };
    const presses = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"] as const;
    window.addEventListener("pointermove", move, true);
    for (const p of presses) window.addEventListener(p, press, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      for (const p of presses) window.removeEventListener(p, press, true);
      window.removeEventListener("keydown", onKey, true);
      ghostRef.current?.end();
      ghostRef.current = null;
      setLifted(null);
    };
  }, [placing, view, panels, doc]);
  /** The insert landed: select the new layer, and pulse its outline. */
  const settled = (frame: Frame, src: string | undefined) => {
    const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
    const host = ghostHost();
    if (!src || !origin || !host) return;
    const b = createBridge(window, () => iframeOf(frame.id)?.contentWindow, origin);
    b.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src });
    b.close();
    void pulseInserted(host, frame, src);
    // MO-LS-11: the new element's selection ring takes over from the ghost. The canvas's overlay selects it once the
    // frame's boxes (after the hot reload) have it.
    selectWhenThere(frame.id, src);
  };
  const selectWhenThere = (frameId: string, src: string, tries = 40) => {
    const link = overlayLink(view);
    const found = link?.resolve(frameId, src, 0);
    if (found) return link!.store.getState().select(found);
    if (tries > 0) setTimeout(() => selectWhenThere(frameId, src, tries - 1), 250);
  };
  useEffect(() => {
    if (!panels?.insertComponent) return;
    const canvas = document.querySelector<HTMLElement>(".ed-canvas");
    if (!canvas) return;
    // The canvas-level scene takes the drop where no live screen is, and on a drawn frame (which wins over a screen under it).
    const blank = (e: { clientX: number; clientY: number }) => {
      const s = sceneDrop();
      const r = canvas.getBoundingClientRect();
      return !!s && (s.frameUnder(e.clientX, e.clientY) || !frameAt(doc.getState().frames, view.getState().camera, r, e.clientX, e.clientY));
    };
    // The pointer, for the ghost: dragover fires on the document wherever the pointer is (never 0,0 but at the very end).
    const track = (e: DragEvent) => {
      if (!draggingRef.current) return;
      if (e.dataTransfer?.types.includes(CARD_MIME) && (e.clientX || e.clientY))
        ghostRef.current?.move(e.clientX, e.clientY, blank(e), canvas.contains(e.target as Node));
    };
    const over = (e: DragEvent) => {
      if (!draggingRef.current || !e.dataTransfer?.types.includes(CARD_MIME)) return;
      e.preventDefault();
      // Off a screen the cursor says not-allowed (the browser's), and no drop is fired.
      e.dataTransfer.dropEffect = blank(e) || ghostRef.current?.valid(e.clientX, e.clientY) ? "copy" : "none";
    };
    const drop = (e: DragEvent) => {
      const c = draggingRef.current;
      if (!c || !e.dataTransfer?.types.includes(CARD_MIME)) return;
      e.preventDefault();
      draggingRef.current = null;
      dropAt(c, e.clientX, e.clientY, blank(e));
    };
    // MO-LS-9 › Interrupted: Esc puts the ghost back on its card and nothing lands.
    const esc = (e: globalThis.KeyboardEvent) => {
      if (!draggingRef.current || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      ghostRef.current?.end();
      ghostRef.current = null;
      draggingRef.current = null;
    };
    window.addEventListener("keydown", esc, true);
    document.addEventListener("dragover", track, true);
    canvas.addEventListener("dragover", over);
    canvas.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("keydown", esc, true);
      document.removeEventListener("dragover", track, true);
      canvas.removeEventListener("dragover", over);
      canvas.removeEventListener("drop", drop);
    };
  }, [panels, doc, view]);

  // V3-06 › Keys, Library drag's keyboard path: Enter on a card enters placing (`library-placing`): the slots of the
  // selected element (else of the selected screen, else the screen at the canvas's middle) show as the insertion line;
  // ↑ ↓ (or ← →) pick a slot, Enter drops it there (the ghost flies from the card), Esc cancels.
  const [keyPlace, setKeyPlace] = useState<{ c: LibraryPart; frame: Frame; slots: DropSpot[]; i: number; card: HTMLElement } | null>(null);
  const placeByKey = async (c: LibraryPart, card: HTMLElement) => {
    setNote(null);
    setPlacing(null);
    const host = ghostHost();
    const sel = overlayLink(view)?.store.getState().selection[0];
    const frames = doc.getState().frames;
    const centre = host?.canvas.getBoundingClientRect();
    const frame =
      (sel && frames.find((f) => f.id === sel.frameId)) ||
      frames.find((f) => f.id === view.getState().selected && !f.draft && f.src) ||
      (centre ? frameAt(frames, view.getState().camera, centre, centre.left + centre.width / 2, centre.top + centre.height / 2)?.frame : undefined);
    if (!frame || !host) return setNote({ text: "Select a screen first, then pick where the component goes.", err: true });
    const tree = await boxTreeOf(frame);
    const slots = tree ? slotsIn(tree, frame.id, sel ? (sel.usage ?? sel.src) : null) : [];
    if (!slots.length) return setNote({ text: "That screen didn't say what is there.", err: true });
    setKeyPlace({ c, frame, slots, i: 0, card });
  };
  useEffect(() => {
    const host = ghostHost();
    if (!keyPlace || !host) return;
    const { c, frame, slots, i, card } = keyPlace;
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
    const cam = view.getState().camera;
    const r = host.canvas.getBoundingClientRect();
    const at = slot.line ?? { x: slot.marker!.x, y: slot.marker!.y, w: 0, h: 0 };
    const p = toScreen(frame, cam, r, at.x, at.y);
    mark.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    if (slot.line) {
      mark.style.width = `${Math.max(2, slot.line.w * cam.zoom)}px`;
      mark.style.height = `${Math.max(2, slot.line.h * cam.zoom)}px`;
    }
    document.body.appendChild(lay);
    const onKey = (e: globalThis.KeyboardEvent) => {
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      if (!step && e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (step) return setKeyPlace((k) => (k ? { ...k, i: (k.i + step + k.slots.length) % k.slots.length } : k));
      setKeyPlace(null);
      if (e.key === "Escape") return;
      const cr = card.getBoundingClientRect();
      const land = landingPoint(slot);
      startGhost(host, card, { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2 }).land(
        toScreen(frame, view.getState().camera, host.canvas.getBoundingClientRect(), land.x, land.y),
      );
      commit(c, slot, frame);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      lay.remove();
    };
  }, [keyPlace, view]);

  const pick = (c: LibraryPart) => {
    setNote(null);
    const sel = overlayLink(view)?.store.getState().selection[0];
    if (sel) return insertInto(c, sel);
    setPlacing((p) => (p?.name === c.name && p.file === c.file ? null : c));
  };

  const q = query.trim().toLowerCase();
  const shown = parts.filter((c) => drawn[c.id] !== "alone" && (!q || c.name.toLowerCase().includes(q) || words(c.name).toLowerCase().includes(q)));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (at) list.current?.querySelector(`[data-id="${CSS.escape(at)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at, ready]);
  // Come from the component's own screen: it is picked, and only the place is left to pick.
  useEffect(() => {
    const c = at && parts.find((p) => p.id === at);
    if (c && panels?.insertComponent) setPlacing(c);
  }, [at, ready]);
  const sections = [{ id: undefined, name: "" }, ...(groups ?? [])]
    .map((g) => ({ ...g, parts: shown.filter((p) => p.library === g.id) }))
    .filter((g) => g.parts.length);
  return (
    <>
      <div className="ed-lib-scroll" ref={list} data-testid="library-components">
        {ready && !shown.length && (
          <p className="ed-lib-hint">{q ? `No component matches "${query.trim()}".` : "This project has no components of its own yet."}</p>
        )}
        <Previews
          className="ed-lib-tiles"
          onDrawn={(id, status) => {
            if (api.getState().drawn[id] !== status) api.setState((s) => ({ drawn: { ...s.drawn, [id]: status } }));
          }}
        >
          {sections.map((g) => [
            sections.length > 1 && g.parts.some(seen) && <h3 key={g.id ?? "own"}>{g.name || "Your own"}</h3>,
            ...g.parts.map((c) => {
              const on = placing?.id === c.id || (!placing && at === c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`ed-lib-tile${seen(c) ? "" : " ed-lib-away"}`}
                  aria-pressed={on}
                  title={c.description ?? c.file}
                  data-testid={seen(c) ? "library-card" : undefined}
                  data-name={c.name}
                  data-id={c.id}
                  draggable={!!panels?.insertComponent}
                  disabled={!panels?.insertComponent}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(CARD_MIME, JSON.stringify({ name: c.name, file: c.file }));
                    e.dataTransfer.setData("text/plain", `<${c.name} />`);
                    e.dataTransfer.effectAllowed = "copy";
                    hideNativeDragImage(e.nativeEvent);
                    const host = ghostHost();
                    ghostRef.current = host ? startGhost(host, e.currentTarget, { x: e.clientX, y: e.clientY }) : null;
                    draggingRef.current = c;
                    lift(c);
                  }}
                  onDragEnd={() => {
                    // A drag that didn't land (Esc, or dropped off the canvas): the ghost flies back to its card.
                    ghostRef.current?.end();
                    ghostRef.current = null;
                    draggingRef.current = null;
                    setLifted(null);
                  }}
                  onClick={() => pick(c)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    void placeByKey(c, e.currentTarget);
                  }}
                >
                  <Tile
                    cell={{
                      key: c.id,
                      id: c.id,
                      ...(seen(c) ? {} : { away: true }),
                      props: { ...usual(c), ...chosen[c.id]?.props },
                      ...(chosen[c.id]?.words ? { words: chosen[c.id]!.words } : {}),
                    }}
                  />
                  <b>
                    <Marked text={words(c.name)} query={query} />
                  </b>
                </button>
              );
            }),
          ])}
        </Previews>
      </div>
      {lifted &&
        createPortal(
          <Previews>
            <Tile cell={{ key: "ghost", id: lifted.c.id, props: usual(lifted.c) }} alone={words(lifted.c.name)} waiting={words(lifted.c.name)} />
          </Previews>,
          lifted.into,
        )}
      {keyPlace ? (
        <p className="ed-lib-note" role="status" data-testid="library-placing" data-slot={keyPlace.i}>
          Placing {words(keyPlace.c.name)} in {words(keyPlace.slots[keyPlace.i]!.name)}. The arrows pick the place, Enter puts it there, Esc cancels.
        </p>
      ) : placing ? (
        <p className="ed-lib-note" role="status" data-testid="library-placing">
          Click where {words(placing.name)} goes on a page, or drag it there. Esc cancels.
        </p>
      ) : note ? (
        <p className={`ed-lib-note${note.err ? " ed-lib-note--err" : ""}`} role={note.err ? "alert" : "status"} data-testid="library-note">
          {note.text}
        </p>
      ) : (
        <p className="ed-lib-hint">Drag one onto a page. It goes into your code as the real component.</p>
      )}
    </>
  );
}

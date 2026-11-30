/**
 * Other people on the canvas beyond their pointers (master doc › E13 People): what they have selected (PP-3: a 1.5 px
 * ring in their colour, no handles, a name tab) and where they are when they are out of view (PP-2: their avatar and
 * an arrow at the window edge; a click flies there, ⇧-click follows). Your own selection goes out the other way:
 * the screen you are on and the element you picked (`commands.where`).
 */
import "@inspa/kit/people.css";
import "./commands.js";
import { useContext, useEffect, useRef, useState } from "react";
import { overlayLink } from "../layers/overlayLink.js";
import { OverlayContext, type ElementRef } from "../overlay/selection.js";
import { createPanelCamera } from "../panels/flights.js";
import { initials, personColor, type Person } from "../session.js";
import { useCommands, useDoc, useSession, useSessionApi, useView, useViewApi } from "../stores.js";
import { useFrameLoop } from "./place.js";

/** Tells the room which screen you are on and what you have selected (PP-3), as the selection changes. */
export function useShareWhere(): void {
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const { where } = useCommands();
  const selected = useView((s) => s.selected);
  const [selection, setSelection] = useState<readonly ElementRef[]>(() => overlay?.getState().selection ?? []);
  useEffect(() => {
    if (!overlay) return;
    setSelection(overlay.getState().selection);
    return overlay.subscribe((s) => setSelection(s.selection));
  }, [overlay]);
  useEffect(() => {
    if (!where) return;
    const el = selection[0];
    const route = frames.find((f) => f.id === (el?.frameId ?? selected) && !f.draft)?.route ?? null;
    where(route, el ? { src: el.src, label: el.name } : null);
  }, [where, selection, selected, frames]);
}

/** PP-3: their selections, placed from the camera and the frame's boxes every animation frame. */
export function PeerSelections() {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const people = useSession((s) => s.people);
  const layer = useRef<HTMLDivElement>(null);
  const ref = useRef({ frames, people });
  ref.current = { frames, people };
  const shown = people.filter((p) => p.route && p.focus?.src);

  useFrameLoop(() => {
    const root = layer.current;
    if (!root) return;
    const { x, y, zoom } = view.getState().camera;
    for (const p of ref.current.people) {
      const node = root.querySelector<HTMLElement>(`[data-theirsel="${p.id}"]`);
      if (!node) continue;
      const f = ref.current.frames.find((fr) => !fr.draft && fr.src && fr.route === p.route);
      const el = f && p.focus ? overlayLink(view)?.resolve(f.id, p.focus.src, 0) : null;
      node.hidden = !el || !f;
      if (!el || !f) continue;
      node.style.cssText = `left:${Math.round(x + (f.x + el.box.x) * zoom)}px;top:${Math.round(y + (f.y + el.box.y) * zoom)}px;width:${Math.round(el.box.width * zoom)}px;height:${Math.round(el.box.height * zoom)}px`;
    }
  }, shown.length > 0);

  if (!shown.length) return null;
  return (
    <div ref={layer} className="ed-ppl-layer" aria-hidden="true">
      {shown.map((p) => (
        <div key={p.id} className="k-theirsel" data-person={personColor(p, people.indexOf(p))} data-theirsel={p.id} data-testid="peer-selection" hidden>
          <span className="k-theirsel-tab k-selchip" data-person={personColor(p, people.indexOf(p))}>
            {p.name}
            {p.focus?.label ? ` · ${p.focus.label}` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

const INSET = 28;

/** PP-2: people whose pointer is out of view, at the edge where they are. */
export function PeerMarkers() {
  const view = useViewApi();
  const session = useSessionApi();
  const { follow } = useCommands();
  const people = useSession((s) => s.people);
  const layer = useRef<HTMLDivElement>(null);
  const peopleRef = useRef(people);
  peopleRef.current = people;
  const withCursor = people.filter((p) => p.cursor);

  useFrameLoop(() => {
    const root = layer.current;
    if (!root) return;
    const { x, y, zoom } = view.getState().camera;
    const w = root.clientWidth;
    const h = root.clientHeight;
    for (const p of peopleRef.current) {
      const node = root.querySelector<HTMLElement>(`[data-marker="${p.id}"]`);
      if (!node) continue;
      if (!p.cursor) {
        node.hidden = true;
        continue;
      }
      const sx = x + p.cursor.x * zoom;
      const sy = y + p.cursor.y * zoom;
      const out = sx < 0 || sy < 0 || sx > w || sy > h;
      node.hidden = !out;
      if (!out) continue;
      const cx = Math.min(w - INSET, Math.max(INSET, sx));
      const cy = Math.min(h - INSET, Math.max(INSET, sy));
      node.style.transform = `translate(${Math.round(cx - 12)}px, ${Math.round(cy - 12)}px)`;
      node.style.setProperty("--k-angle", `${Math.round((Math.atan2(sy - cy, sx - cx) * 180) / Math.PI)}deg`);
    }
  }, withCursor.length > 0);

  const go = (p: Person, shift: boolean) => {
    if (!p.cursor) return;
    if (shift && follow) return follow(p.id);
    // A click flies there (spring.camera); following stops when you do anything yourself.
    session.getState().mirror({ following: null });
    const root = layer.current;
    const w = root?.clientWidth ?? window.innerWidth;
    const h = root?.clientHeight ?? window.innerHeight;
    const { zoom } = view.getState().camera;
    createPanelCamera(view, () => ({ w, h })).fly({ zoom, x: w / 2 - p.cursor.x * zoom, y: h / 2 - p.cursor.y * zoom });
  };

  if (!withCursor.length) return null;
  return (
    <div ref={layer} className="ed-ppl-layer" data-testid="peer-markers">
      {people.map((p, i) =>
        p.cursor ? (
          <button
            key={p.id}
            type="button"
            className="k-offscreen ed-ppl-marker"
            data-person={personColor(p, i)}
            data-marker={p.id}
            data-testid="peer-marker"
            aria-label={`${p.name}, out of view. Click to go to them, Shift-click to follow`}
            title={`${p.name}: click to go there, ⇧-click to follow`}
            hidden
            onClick={(e) => go(p, e.shiftKey)}
          >
            <span className="v-av" data-person={personColor(p, i)}>
              {initials(p.name) || "?"}
            </span>
            <svg className="k-offscreen-arrow" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M2 1l6 4-6 4z" />
            </svg>
          </button>
        ) : null,
      )}
    </div>
  );
}

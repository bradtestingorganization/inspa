/**
 * The navigator (master doc › E03 Canvas, SH-4): the bottom-right island, 12 px from both edges, and how you get back
 * when you're lost in a 40-screen app. − and + step the zoom presets (camera.ts); the percentage, in mono with tabular
 * figures, opens the zoom menu (Zoom to fit ⇧1, Zoom to selection ⇧2, 50%, 100% ⌘0, 200%); Fit all; and the minimap
 * toggle (M), with the minimap (SH-5) above the island.
 *
 * Only the percentage renders on a camera change, and only when its rounded value does. Zooming from here is about the
 * middle of the window; the menu is the view store's "zoom" popover, so Escape and a press outside close it as they
 * close the project island's (popovers.tsx).
 *
 * ⌘\ (hide all chrome, SY-1) is the shell's key (keys.ts), not bound here: the navigator and the minimap read the view
 * store's `chromeHidden` like the other islands, slide 8 px toward their edge and take no input (E03 SH-5, "Hidden:
 * with ⌘\, like all chrome"). Hiding closes the zoom menu with every other popover; the minimap stays open under it and
 * comes back with the chrome.
 */
import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { readoutStep } from "./camera.js";
import { fitCamera, zoomAt } from "./doc.js";
import { CanvasDial } from "./frames/CanvasDial.js";
import { Minimap } from "./Minimap.js";
import { isMinimapKey } from "./map-geometry.js";
import type { ViewStore } from "./view.js";
import { useDoc, useView, useViewApi } from "./stores.js";
import { tip } from "./surfaces/tips.js";

/** The zoom menu's fixed zooms, after Fit and Selection. */
export const MENU_ZOOMS: readonly { zoom: number; keys?: string; aria?: string }[] = [{ zoom: 0.5 }, { zoom: 1, keys: "⌘0", aria: "Meta+0" }, { zoom: 2 }];

/**
 * − and + from the zoom the readout shows (rounded to 1%), so a step always changes the readout: a fit that lands at
 * 99.99% reads 100%, and + goes to 150%, not to exactly 100%. The same rule as ⌘+ / ⌘− (camera.ts readoutStep).
 */
export const navigatorStep: (zoom: number, dir: 1 | -1) => number = readoutStep;

const noInput = () => {};

/** M toggles the minimap; with the chrome hidden it brings the chrome back with the minimap open, as ⇧H does History. */
export function pressMinimapKey(view: ViewStore): void {
  const s = view.getState();
  if (s.chromeHidden) s.toggleChrome();
  if (!s.chromeHidden || !s.minimap) s.toggleMinimap();
}

/** M opens and closes the minimap, wherever focus is but a text field. */
export function useMinimapKey(view: ViewStore) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !isMinimapKey(e)) return;
      e.preventDefault();
      pressMinimapKey(view);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view]);
}

/**
 * `onInput` hears the person move the camera from here (−, +, the zoom menu, the minimap), before the camera moves: the
 * canvas stops a flight or an ease where it is (SH-2, "Any input stops the flight") and no longer restores a saved
 * camera over it. `onFit` is the person's fit, so it does the same. `onSettle` hears a zoom from here land (−, +, the
 * menu's 50/100/200%): the canvas eases the camera back inside the soft bounds, as after ⌘+ / ⌘− (SH-2). Keep
 * `onInput` and `onSettle` stable (useCallback): the zoom handlers depend on them.
 */
export function Navigator({
  onFit,
  onInput = noInput,
  onSettle = noInput,
  canvas,
}: {
  onFit: () => void;
  onInput?: () => void;
  onSettle?: () => void;
  canvas: RefObject<HTMLDivElement | null>;
}) {
  const view = useViewApi();
  const pct = useView((s) => Math.round(s.camera.zoom * 100));
  const minimap = useView((s) => s.minimap);
  const menu = useView((s) => s.popover === "zoom");
  const hidden = useView((s) => s.chromeHidden);

  /** The camera at `zoom`, about the middle of the window. */
  const zoomTo = useCallback(
    (zoom: number) => {
      const el = canvas.current;
      const c = view.getState().camera;
      if (!el) return;
      onInput();
      view.getState().setCamera(zoomAt(c, zoom / c.zoom, el.clientWidth / 2, el.clientHeight / 2));
      onSettle();
    },
    [canvas, view, onInput, onSettle],
  );
  const step = (dir: 1 | -1) => zoomTo(navigatorStep(view.getState().camera.zoom, dir));
  useMinimapKey(view);

  return (
    <>
      {minimap && <Minimap canvas={canvas} hidden={hidden} onInput={onInput} />}
      {menu && <ZoomMenu pct={pct} onFit={onFit} onInput={onInput} zoomTo={zoomTo} canvas={canvas} overMap={minimap} />}
      <div
        className="e-isl ed-br ed-isl ed-nav"
        role="group"
        aria-label="Navigator"
        data-testid="editor-navigator"
        data-hidden={hidden ? "" : undefined}
        inert={hidden}
      >
        <button
          type="button"
          className="ed-press ed-ib"
          aria-label="Zoom out"
          {...tip("Zoom out", "⌘−")}
          data-testid="editor-zoom-out"
          onClick={() => step(-1)}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          className="ed-press ed-zoom"
          aria-label={`Zoom ${pct}%`}
          {...tip("Zoom")}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-testid="editor-zoom-pct"
          onClick={() => view.getState().toggle("zoom")}
        >
          {pct}%
        </button>
        <button type="button" className="ed-press ed-ib" aria-label="Zoom in" {...tip("Zoom in", "⌘+")} data-testid="editor-zoom-in" onClick={() => step(1)}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <span className="ed-div" aria-hidden="true" />
        <CanvasDial />
        <span className="ed-div" aria-hidden="true" />
        <button
          type="button"
          className="ed-press ed-ib"
          aria-label="Fit all"
          {...tip("Fit all", "⇧1")}
          aria-keyshortcuts="Shift+1"
          data-testid="editor-fit"
          onClick={onFit}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
          </svg>
        </button>
        <button
          type="button"
          className="ed-press ed-ib"
          aria-label="Minimap"
          {...tip("Minimap", "M")}
          aria-keyshortcuts="M"
          aria-pressed={minimap}
          data-testid="editor-minimap-toggle"
          onClick={() => view.getState().toggleMinimap()}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 4l4-1.5 4 1.5 4-1.5v9.5L10 13l-4-1.5L2 13z" />
            <path d="M6 2.5v9M10 4v9" />
          </svg>
        </button>
      </div>
    </>
  );
}

/** The zoom menu above the navigator: arrow keys walk it, a pick closes it and gives focus back to the percentage. */
function ZoomMenu({
  pct,
  onFit,
  onInput,
  zoomTo,
  canvas,
  overMap,
}: {
  pct: number;
  onFit: () => void;
  onInput: () => void;
  zoomTo: (z: number) => void;
  canvas: RefObject<HTMLDivElement | null>;
  overMap: boolean;
}) {
  const view = useViewApi();
  const selected = useView((s) => s.selected);
  const frame = useDoc((s) => (selected ? (s.frames.find((f) => f.id === selected) ?? null) : null));
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")?.focus();
  }, []);

  const pick = (run: () => void) => {
    run();
    view.getState().open(null);
    document.querySelector<HTMLElement>('[data-testid="editor-zoom-pct"]')?.focus();
  };
  const toSelection = () => {
    const el = canvas.current;
    if (!el || !frame) return;
    onInput();
    view.getState().setCamera(fitCamera([frame], el.clientWidth, el.clientHeight));
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(root.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return (
    <div
      ref={root}
      className="ed-pop ed-zoom-menu"
      role="menu"
      aria-label="Zoom"
      data-testid="editor-zoom-menu"
      data-over-map={overMap ? "" : undefined}
      onKeyDown={onKey}
    >
      <button type="button" role="menuitem" className="ed-li" aria-keyshortcuts="Shift+1" onClick={() => pick(onFit)}>
        Zoom to fit<kbd className="ed-kbd">⇧1</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ed-li"
        aria-keyshortcuts="Shift+2"
        disabled={!frame}
        title={frame ? undefined : "Select a screen first"}
        onClick={() => pick(toSelection)}
      >
        Zoom to selection<kbd className="ed-kbd">⇧2</kbd>
      </button>
      <span className="ed-sep" role="separator" />
      {MENU_ZOOMS.map((z) => (
        <button
          key={z.zoom}
          type="button"
          role="menuitemradio"
          aria-checked={pct === Math.round(z.zoom * 100)}
          className="ed-li"
          aria-keyshortcuts={z.aria}
          onClick={() => pick(() => zoomTo(z.zoom))}
        >
          {Math.round(z.zoom * 100)}%{z.keys && <kbd className="ed-kbd">{z.keys}</kbd>}
        </button>
      ))}
    </div>
  );
}

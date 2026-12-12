/**
 * Zoom, fit and the minimap (master doc › Canvas screens › V3-05 Islands, state 6 and 7; replaces E03 SH-4's
 * bottom-right navigator island, which is gone). The zoom % lives in the share island (PeopleIsland.tsx); it opens the
 * zoom menu, which this renders because its rows move the camera: Zoom in ⌘+, Zoom out ⌘−, 100% ⌘0, Fit all ⇧1, Fit
 * selection ⇧2, and Minimap M. The minimap is a 220 × 140 card under the share island (8 px gap, right edges
 * aligned); M, or the menu's row, opens and closes it.
 *
 * Motion (V3-05 › Motion): the menu grows from the zoom % on glide and leaves on the fade (the Popover primitive's
 * liquid mode, MO-ISL-9/11) with one gliding highlight pill (MO-ISL-10). Picking Minimap morphs that row into the card
 * (liquid.morph, FLIP from the row to the card, MO-ISL-12) while the menu leaves; M opens it on glide from the island
 * instead, and closes it on the fade.
 *
 * Zooming from here is about the middle of the window. ⌘\ (hide all chrome, SY-1) hides the minimap with the islands.
 */
import { liquid } from "@inspa/kit/motion";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { readoutStep } from "./camera.js";
import { fitCamera, zoomAt } from "./doc.js";
import { Minimap } from "./Minimap.js";
import { isMinimapKey } from "./map-geometry.js";
import type { ViewStore } from "./view.js";
import { usePresence } from "./sheets/Sheet.js";
import { Popover } from "./surfaces/Popover.js";
import { useCommands, useDoc, useView, useViewApi } from "./stores.js";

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

/** The Minimap row's rect when it was picked: the card morphs out of it (MO-ISL-12). Read once, by the next card. */
let morphFrom: { left: number; top: number; width: number; height: number } | null = null;

/**
 * `onInput` hears the person move the camera from here (the zoom menu, the minimap), before the camera moves: the
 * canvas stops a flight or an ease where it is (SH-2) and no longer restores a saved camera over it. `onFit` is the
 * person's fit, so it does the same. `onSettle` hears a zoom from here land: the canvas eases the camera back inside
 * the soft bounds, as after ⌘+ / ⌘− (SH-2). Keep `onInput` and `onSettle` stable (useCallback).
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
  const minimap = useView((s) => s.minimap);
  const pop = useView((s) => s.popover);
  const hidden = useView((s) => s.chromeHidden);
  const menu = usePresence<"zoom" | "more">(pop === "zoom" ? "zoom" : pop === "more" ? "more" : null);
  const map = usePresence(minimap ? true : null);

  /** The camera at `zoom`, about the middle of the window. */
  const zoomTo = useCallback(
    (zoom: number) => {
      const el = canvas.current;
      const c = view.getState().camera;
      if (!el) return;
      onInput();
      view.getState().setCamera(zoomAt(c, zoom / c.zoom, el.clientWidth / 2, el.clientHeight / 2), "user");
      onSettle();
    },
    [canvas, view, onInput, onSettle],
  );
  useMinimapKey(view);

  return (
    <>
      {map.shown && (
        <MinimapCard closing={map.closing}>
          <Minimap canvas={canvas} hidden={hidden} onInput={onInput} />
        </MinimapCard>
      )}
      {menu.shown && <ZoomMenu kind={menu.shown} closing={menu.closing} onFit={onFit} onInput={onInput} zoomTo={zoomTo} canvas={canvas} />}
    </>
  );
}

/** The minimap's card motion: a morph out of the menu row it was picked from, else an enter from the island; the fade out. */
function MinimapCard({ closing, children }: { closing: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current?.firstElementChild as HTMLElement | null;
    if (!el) return;
    if (closing) {
      if (entered.current) void liquid.exit(el, { remove: false });
      return;
    }
    entered.current = true;
    const from = morphFrom;
    morphFrom = null;
    if (from) void liquid.morph(el, from, { spring: "glide", radius: 14 });
    else void liquid.enter(el, { spring: "glide", origin: "100% 0" });
  }, [closing]);
  return (
    <div ref={ref} className="ed-mapcard" inert={closing || undefined}>
      {children}
    </div>
  );
}

const ICON = {
  in: "M8 3v10M3 8h10",
  out: "M3 8h10",
  actual: "M2.5 4.5h11v7h-11zM6 8h4",
  fit: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10",
  sel: "M4.5 4.5h7v7h-7zM2 2l1.5 1.5M14 2l-1.5 1.5M2 14l1.5-1.5M14 14l-1.5-1.5",
  map: "M2 4l4-1.5 4 1.5 4-1.5v9.5L10 13l-4-1.5L2 13zM6 2.5v9M10 4v9",
  share: "M4 11V13.5h8V11M8 2.5v7M5.5 5L8 2.5 10.5 5",
};

function Row({
  icon,
  label,
  keys,
  aria,
  testId,
  run,
  keepOpen,
  disabled,
  why,
  checked,
}: {
  icon: keyof typeof ICON;
  label: string;
  keys: string;
  aria?: string;
  testId?: string;
  run: (row: HTMLElement) => void;
  keepOpen?: boolean;
  disabled?: boolean;
  why?: string;
  checked?: boolean;
}) {
  const view = useViewApi();
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      className="ed-li ed-press"
      aria-keyshortcuts={aria}
      aria-disabled={disabled || undefined}
      title={disabled ? why : undefined}
      data-testid={testId}
      onClick={(e) => {
        if (disabled) return;
        const row = e.currentTarget;
        run(row);
        if (keepOpen) return;
        view.getState().open(null);
        document.querySelector<HTMLElement>('[data-testid="editor-zoom-pct"], [data-testid="editor-more"]')?.focus();
      }}
    >
      <svg
        className="ed-li-ic"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={ICON[icon]} />
      </svg>
      <span className="ed-li-t">{label}</span>
      <kbd className="ed-kbd">{keys}</kbd>
    </button>
  );
}

const zoomAnchor = () => document.querySelector<HTMLElement>('[data-testid="editor-zoom-pct"]');
const moreAnchor = () => document.querySelector<HTMLElement>('[data-testid="editor-more"]');
/** V3-05 › Anatomy: the share island's menus line up with its right edge, not their button's. */
const shareIsland = () => document.querySelector<HTMLElement>('[data-testid="people-island"]');

/** The zoom menu (or md overflow ⋯ menu, MO-TH-4) 6 px under its button, its right edge on the share island's (V3-05). */
function ZoomMenu({
  kind,
  closing,
  onFit,
  onInput,
  zoomTo,
  canvas,
}: {
  kind: "zoom" | "more";
  closing: boolean;
  onFit: () => void;
  onInput: () => void;
  zoomTo: (z: number) => void;
  canvas: RefObject<HTMLDivElement | null>;
}) {
  const view = useViewApi();
  const { share } = useCommands();
  const selected = useView((s) => s.selected);
  const minimap = useView((s) => s.minimap);
  const pct = useView((s) => Math.round(s.camera.zoom * 100));
  const frame = useDoc((s) => (selected ? (s.frames.find((f) => f.id === selected) ?? null) : null));
  const onClose = useCallback(() => view.getState().open(null), [view]);
  const step = (dir: 1 | -1) => zoomTo(navigatorStep(view.getState().camera.zoom, dir));
  const toSelection = () => {
    const el = canvas.current;
    if (!el || !frame) return;
    onInput();
    view.getState().setCamera(fitCamera([frame], el.clientWidth, el.clientHeight), "fit");
  };
  const more = kind === "more";
  return (
    <Popover
      anchor={more ? moreAnchor : zoomAnchor}
      alignTo={shareIsland}
      label={more ? "Zoom and share" : "Zoom"}
      role="menu"
      onClose={onClose}
      side="r"
      testId={more ? "editor-more-menu" : "editor-zoom-menu"}
      className={more ? "v-menu--more ed-menu ed-zoom-menu" : "ed-menu ed-zoom-menu"}
      keepOpenOn=".ed-isl"
      gap={6}
      liquid
      closing={closing}
    >
      <Row icon="in" label="Zoom in" keys="⌘+" aria="Meta+Equal" testId="editor-zoom-in" run={() => step(1)} keepOpen />
      <Row icon="out" label="Zoom out" keys="⌘−" aria="Meta+Minus" testId="editor-zoom-out" run={() => step(-1)} keepOpen />
      <Row icon="actual" label={more ? `100% (${pct}%)` : "100%"} keys="⌘0" aria="Meta+0" testId="editor-zoom-100" run={() => zoomTo(1)} />
      <span className="ed-sep" role="separator" />
      <Row icon="fit" label="Fit all" keys="⇧1" aria="Shift+1" testId="editor-fit" run={onFit} />
      <Row
        icon="sel"
        label="Fit selection"
        keys="⇧2"
        aria="Shift+2"
        testId="editor-fit-selection"
        run={toSelection}
        disabled={!frame}
        why="Select a screen first"
      />
      <span className="ed-sep" role="separator" />
      <Row
        icon="map"
        label="Minimap"
        keys="M"
        aria="M"
        testId="editor-minimap-toggle"
        checked={minimap}
        run={(row) => {
          if (!minimap) morphFrom = row.getBoundingClientRect();
          view.getState().toggleMinimap();
        }}
      />
      {more && (
        <>
          <span className="ed-sep" role="separator" />
          <Row icon="share" label="Share" keys="" testId="editor-more-share" run={() => (share ? share() : view.getState().open("share"))} keepOpen={!share} />
        </>
      )}
    </Popover>
  );
}

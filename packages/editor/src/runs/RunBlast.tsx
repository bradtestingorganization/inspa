/**
 * The blast radius of an agent's run, before it lands (#918; master doc › E09 Inspector IN-11 Used on, PANEL-Actions
 * P0-8, E11 RN-5 and the Run context): "Changes N screens", with a snapshot tile of every canvas screen that renders a
 * file the run would write, plus the screens of the page the prompt was made on (`runScreens`). It shows on
 * the approval card (the held step's files, before it is allowed).
 *
 * The same model as Used on (`affectedScreens` over each screen's `inspa:page-srcs`, `planTargets` for whole files) and
 * the same tiles (`useThumb`, the canvas's snapshot source, re-shot after a hot reload). It shows only when the run
 * changes more than one screen: one screen is the one the prompt was made on, and there is nothing to warn about.
 *
 * A tile click flies the camera to its screen and selects nothing, so the card stays as it is. Plain screen names only (title, aria-label), never a file path. It alone reads the frames and the page srcs, so
 * a page report re-renders this strip, never the card around it.
 */
import { useContext, useMemo } from "react";
import { useStore, type StoreApi } from "zustand";
import { createStore } from "zustand/vanilla";
import "@inspa/kit/inspector.css";
import { SAFE_MARGIN } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import type { Frame } from "../doc.js";
import { matchRoute } from "../flow/routes.js";
import { flyTo } from "../inspector/glide.js";
import { useThumb } from "../inspector/thumbs.js";
import { OverlayContext, type OverlayState } from "../overlay/selection.js";
import { useDoc, useViewApi } from "../stores.js";
import type { ViewStore } from "../view.js";
import { affectedScreens, planTargets } from "../usedOn.js";

/** At most this many tiles (IN-11's six), then "+n". */
const TILES = 6;

/** "Changes 2 screens": the strip's caption (P0-8). */
export function blastWords(n: number): string {
  return n === 1 ? "Changes 1 screen" : `Changes ${n} screens`;
}

/** Flies to a page, from anything drawn inside the editor. A menu it is pressed in stays open, and is kept clear too. */
export function goToPage(view: ViewStore, f: Frame, from: HTMLElement): void {
  const canvas = from.closest('[data-testid="editor"]')?.querySelector<HTMLElement>(".ed-canvas");
  if (!canvas?.clientWidth || !canvas.clientHeight) return;
  const insets = canvasSafeArea(canvas);
  const menu = from.closest<HTMLElement>(".ed-pop")?.getBoundingClientRect();
  if (menu) insets.right = Math.max(insets.right, canvas.getBoundingClientRect().right - menu.left + SAFE_MARGIN);
  flyTo(view, f, canvas.clientWidth, canvas.clientHeight, insets);
}

type Srcs = OverlayState["srcs"];
const NO_OVERLAY: StoreApi<{ srcs: Srcs }> = createStore(() => ({ srcs: {} as Srcs }));
/** The page srcs per frame; none outside an editor with an overlay (a card drawn on its own). */
function useSrcs(): Srcs {
  const store: StoreApi<{ srcs: Srcs }> = useContext(OverlayContext) ?? NO_OVERLAY;
  return useStore(store, (s) => s.srcs);
}

/**
 * `section`: drawn as an inspector section (the run inspector), headed "Screens" with its count, as IN-11's "Used on ·
 * 2 screens"; else a plain block inside a card.
 */
/**
 * The screens a run changes, in the canvas's order: every screen whose page renders one of `files`, plus the screens of
 * `route`, the page the prompt was made on (as the canvas hold finds them, RunsCanvas): the selected screen's own page
 * may not have reported its srcs (its notes are the editor's), and the run edits that page whatever its files. Drafts
 * and option frames are not screens of the app. Empty when that is one screen or none: nothing to warn about.
 */
export function runScreens(
  frames: readonly Frame[],
  srcs: Readonly<Record<string, readonly string[] | undefined>>,
  files: readonly string[] | undefined,
  route: string | undefined,
): Frame[] {
  const screens = frames.filter((f) => !f.draft && !f.id.startsWith("option-"));
  const hit = new Set(affectedScreens(screens, srcs, planTargets(files), null).map((f) => f.id));
  const out = screens.filter((f) => hit.has(f.id) || (!!route && f.route === route));
  return out.length < 2 ? [] : out;
}

export function RunBlast({
  files,
  route,
  pages,
}: {
  /** Every page it shows on, when the code tells: the count, and the pages drawn. */
  pages?: readonly string[];
  files: readonly string[] | undefined;
  /** The app route the prompt was made on (`Run.route`). */
  route?: string | undefined;
}) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const srcs = useSrcs();
  // A new array on most renders of the card: key the work on its contents.
  const key = (files ?? []).join("\n");
  const every = pages?.join("\n");
  const hit = useMemo(() => {
    if (!every) return runScreens(frames, srcs, key ? key.split("\n") : [], route);
    const on = every.split("\n");
    return frames.filter((f) => !f.draft && !f.id.startsWith("option-") && !!f.route && on.some((p) => p === f.route || matchRoute(p, f.route)));
  }, [frames, srcs, key, route, every]);
  if (hit.length < 2) return null;
  const shown = hit.slice(0, TILES);
  const more = hit.length - shown.length;
  const words = pages ? `Changes ${pages.length} pages` : blastWords(hit.length);
  const go = (f: Frame, el: HTMLElement) => goToPage(view, f, el);
  return (
    <div className="ed-run-blast" data-testid="run-blast" data-count={hit.length} role="group" aria-label={words}>
      <div className="v-blast">
        {shown.map((f) => (
          <RunBlastTile key={f.id} frame={f} onGo={go} />
        ))}
        {more > 0 && (
          <span className="more" aria-label={`and ${more} more`}>
            +{more}
          </span>
        )}
      </div>
      <p className="ed-run-blast-words" data-testid="run-blast-changes">
        {words}
      </p>
    </div>
  );
}

/** One screen the run changes: its snapshot tile, outlined orange (it changes), named in its title. */
function RunBlastTile({ frame: f, onGo }: { frame: Frame; onGo: (f: Frame, el: HTMLElement) => void }) {
  const tile = useThumb(f.id);
  return (
    <button
      type="button"
      className="hit"
      aria-label={`${f.name}, changes with this run`}
      title={f.name}
      data-testid="run-blast-screen"
      data-frame-id={f.id}
      onClick={(e) => onGo(f, e.currentTarget)}
    >
      {tile && (
        <img
          src={tile}
          alt=""
          draggable={false}
          decoding="async"
          data-testid="run-blast-thumb"
          onError={(e) => (e.currentTarget.style.display = "none")}
          onLoad={(e) => (e.currentTarget.style.display = "")}
        />
      )}
    </button>
  );
}

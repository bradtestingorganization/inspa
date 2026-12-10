/**
 * The blast radius of an agent's run, before it lands (#918; master doc › E09 Inspector IN-11 Used on, PANEL-Actions
 * P0-8, E11 RN-5 and the Run context): "Changes N screens", with a snapshot tile of every canvas screen that renders a
 * file the run would write. It shows on the Plan first card (the plan's files, before anything is edited), on the
 * approval card (the held step's files, before it is allowed) and in the run inspector while either waits.
 *
 * The same model as Used on (`affectedScreens` over each screen's `inspa:page-srcs`, `planTargets` for whole files) and
 * the same tiles (`useThumb`, the canvas's snapshot source, re-shot after a hot reload). It shows only when the run
 * changes more than one screen: one screen is the one the prompt was made on, and there is nothing to warn about.
 *
 * A tile click flies the camera to its screen and selects nothing, so the plan's edited steps and the card stay as they
 * are. Plain screen names only (title, aria-label), never a file path. It alone reads the frames and the page srcs, so
 * a page report re-renders this strip, never the stack or the card around it.
 */
import { useContext, useMemo } from "react";
import { useStore, type StoreApi } from "zustand";
import { createStore } from "zustand/vanilla";
import "@inspa/kit/inspector.css";
import type { Frame } from "../doc.js";
import { flyTo } from "../inspector/glide.js";
import { useThumb } from "../inspector/thumbs.js";
import { OverlayContext, type OverlayState } from "../overlay/selection.js";
import { useDoc, useViewApi } from "../stores.js";
import { affectedScreens, planTargets } from "../usedOn.js";

/** At most this many tiles (IN-11's six), then "+n". */
const TILES = 6;

/** "Changes 2 screens": the strip's caption (P0-8). */
export function blastWords(n: number): string {
  return n === 1 ? "Changes 1 screen" : `Changes ${n} screens`;
}

/** The right-slot island's width when it is open (the run inspector or the inspector), else 0: what flyTo keeps clear. */
function slotWidth(from: Element | null): number {
  const slot = from?.closest('[data-testid="editor"]')?.querySelector<HTMLElement>('[data-testid="editor-inspector"]:not([data-hidden])');
  return slot?.offsetWidth ?? 0;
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
export function RunBlast({ files, testId = "run-blast", section = false }: { files: readonly string[] | undefined; testId?: string; section?: boolean }) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const srcs = useSrcs();
  // A new array on most renders of the card: key the work on its contents.
  const key = (files ?? []).join("\n");
  const hit = useMemo(() => affectedScreens(frames, srcs, planTargets(key ? key.split("\n") : []), null), [frames, srcs, key]);
  if (hit.length < 2) return null;
  const shown = hit.slice(0, TILES);
  const more = hit.length - shown.length;
  const words = blastWords(hit.length);
  const go = (f: Frame, el: HTMLElement) => {
    const canvas = el.closest('[data-testid="editor"]')?.querySelector<HTMLElement>(".ed-canvas");
    if (canvas?.clientWidth && canvas.clientHeight) flyTo(view, f, canvas.clientWidth, canvas.clientHeight, slotWidth(el));
  };
  const Box = section ? "section" : "div";
  return (
    <Box className={section ? "v-sec ed-run-blast" : "ed-run-blast"} data-testid={testId} data-count={hit.length} role={section ? undefined : "group"} aria-label={words}>
      {section && (
        <span className="v-sh">
          Screens
          <span className="n">{hit.length}</span>
        </span>
      )}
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
      <p className="ed-run-blast-words" data-testid={`${testId}-changes`}>
        {words}
      </p>
    </Box>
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

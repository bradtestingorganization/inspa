/**
 * The explore pile (DX-8, #1313; master doc › V3-08 "Explore pile", PF-Explore "every pick keeps its losers"): after a
 * pick, the screen's frame carries a chip, "2 explore drafts", for the options that lost. They are explore drafts on the
 * explore ref, so the host reads the piles from there (a reload keeps them) and hands them in with `setExplorePiles`.
 * Clicking the chip unfolds the pile: Screens › Drafts turns on, so the losers show beside the frame at 60% with their
 * Rejected chip and reasons; Esc or a second click folds them back. Throwing the drafts away empties the pile and the
 * chip goes. Nothing here touches the working tree.
 */
import { useEffect, useRef } from "react";
import { createStore, useStore } from "zustand";
import { prefersReducedMotion, settleMs, springLinear, springs } from "@inspa/kit/motion";
import type { Frame } from "../doc.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { panelLink } from "../panels/panelLink.js";
import { fitBox } from "../camera.js";
import { createPanelCamera } from "../panels/flights.js";
import { frameBox } from "../panels/geometry.js";
import { useCommands, useDocApi, useViewApi, type EditorCommands } from "../stores.js";
import type { ViewStore } from "../view.js";

export interface ExplorePileState {
  /** Each screen frame's pile: the frame ids of the explore drafts that lost a pick made on it. */
  piles: Readonly<Record<string, readonly string[]>>;
  /** The frame whose pile is unfolded, or null. */
  open: string | null;
}

/** The piles of this window's canvas. The host writes them; the chips read them. */
export const explorePileStore = createStore<ExplorePileState>(() => ({ piles: {}, open: null }));

/** The host's piles, as read from the explore ref (an empty pile has no entry). An unfolded pile that is gone folds. */
export function setExplorePiles(piles: Readonly<Record<string, readonly string[]>>): void {
  const { open } = explorePileStore.getState();
  explorePileStore.setState({ piles, open: open && piles[open]?.length ? open : null });
}

/** "1 explore draft", "2 explore drafts". */
export function pileLabel(count: number): string {
  return `${count} explore draft${count === 1 ? "" : "s"}`;
}

/** Unfold (or fold) frame `id`'s pile: Screens › Drafts is what puts the losers on the canvas (RN-8). */
export function unfoldPile(id: string, on: boolean, view: ViewStore, commands: Pick<EditorCommands, "showRejected">): void {
  explorePileStore.setState({ open: on ? id : null });
  const panels = panelLink(view);
  // Without a rail (a canvas alone), ask the host directly.
  if (panels) panels.getState().setScreensFilter(on ? "drafts" : "all");
  else commands.showRejected?.(on);
}

export function ExplorePileChip({ frame }: { frame: Frame }) {
  const ids = useStore(explorePileStore, (s) => s.piles[frame.id]);
  const open = useStore(explorePileStore, (s) => s.open === frame.id);
  const view = useViewApi();
  const doc = useDocApi();
  const commands = useCommands();
  const ref = useRef<HTMLButtonElement>(null);
  const count = ids?.length ?? 0;
  const seen = useRef(0);

  // The chip bumps once (1 → 1.08 → 1, snap) as a loser arrives in it; its count changes in place.
  useEffect(() => {
    const el = ref.current;
    const grew = count > seen.current;
    seen.current = count;
    if (!grew || !el || typeof el.animate !== "function" || prefersReducedMotion()) return;
    el.animate([{ scale: "1" }, { scale: "1.08" }, { scale: "1" }], { duration: settleMs(springs.snap), easing: springLinear(springs.snap) });
  }, [count]);

  const unfold = (on: boolean) => unfoldPile(frame.id, on, view, commands);

  // Unfolded, the camera eases out to take in the frame and its pile once the losers are on the canvas (the drafts
  // reload puts them there), so they are seen beside it rather than off screen. Once per unfold.
  useEffect(() => {
    if (!open || !ids?.length) return;
    const want = [frame.id, ...ids];
    let off: (() => void) | null = null;
    const tryFly = (): boolean => {
      const boxes = want.map((id) => doc.getState().frames.find((f) => f.id === id));
      if (boxes.some((b) => !b)) return false;
      const bs = boxes.map((b) => frameBox(b!));
      const x = Math.min(...bs.map((b) => b.x));
      const y = Math.min(...bs.map((b) => b.y));
      const box = { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
      const w = window.innerWidth;
      const h = window.innerHeight;
      const rail = document.querySelector(".ed-rail")?.getBoundingClientRect();
      const insets = { left: (rail ? rail.right : 0) + 12, right: 12, top: 64, bottom: 76 };
      createPanelCamera(view, () => ({ w, h })).fly(fitBox(box, w, h, insets, view.getState().camera.zoom));
      return true;
    };
    if (!tryFly()) {
      off = doc.subscribe(() => {
        if (tryFly()) {
          off?.();
          off = null;
        }
      });
    }
    return () => off?.();
    // Only when the pile unfolds, not as its frames move.
  }, [open]);

  // Esc folds the pile back while it is open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) unfoldPile(frame.id, false, view, commands);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, frame.id, view, commands]);

  if (!count) return null;
  return (
    <button
      ref={ref}
      type="button"
      className={open ? "v-chip v-chip--on" : "v-chip"}
      data-testid="explore-pile"
      data-state={open ? "open" : "closed"}
      aria-expanded={open}
      title={open ? "Fold them back (Esc)" : "Show the options you didn't pick"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => unfold(!open)}
    >
      <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true" style={{ flex: "none" }}>
        <rect x="0.75" y="0.75" width="12.5" height="8.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 1.5" />
      </svg>
      {pileLabel(count)}
    </button>
  );
}

export const EXPLORE_PILE_CHIP: FrameChip = { id: "explore-pile", order: 7, kind: "other", Chip: ExplorePileChip };

registerFrameChip(EXPLORE_PILE_CHIP);

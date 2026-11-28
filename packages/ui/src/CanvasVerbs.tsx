/**
 * The omnibar's verbs on the canvas home, from the keyboard and the pointer (#1359, #1360):
 * `T` drafts a ticket for the selected screen (or the session), and holding `Q` opens the wheel
 * (./Wheel.tsx) at the pointer, on the screen under it or, over empty canvas, on the session.
 *
 * What each slice does here, and why some are dimmed:
 *   Ask      the omnibar, on that screen or the session
 *   Options  dimmed: options need one element
 *   Note     dimmed: notes are pinned to elements
 *   Ticket   the ticket draft
 *   Check    the session's design check, which is first in the Hand off sheet; dimmed on a screen
 *   Open     a screen: go in (the editor); empty canvas: go up one level (every session)
 */
import { type ReactNode, useEffect, useRef } from "react";
import { type Screen, screenTitle } from "./canvasModel.js";
import type { VerbId } from "./palette/verbs.js";
import { useWheel, type WheelAction, type WheelTarget } from "./Wheel.js";

export interface CanvasVerbsOptions {
  screens: readonly Screen[];
  sessionName: string;
  /** The one selected screen, when exactly one is. */
  selected: Screen | undefined;
  /** Something modal is up (the omnibar, Present): the keys do nothing. */
  blocked: boolean;
  /** Open the omnibar on a screen (it becomes the selection), or on the session (`null`). */
  ask: (screen: Screen | null) => void;
  /** Go into a screen. */
  open: (screen: Screen) => void;
  /** Draft a ticket; omitted = the slice is dimmed and `T` does nothing. */
  ticket?: ((screen: Screen | null) => void) | undefined;
  /** Go up one level, to every session; omitted = dimmed. */
  up?: (() => void) | undefined;
  /** The session's design check (the Hand off sheet); omitted = dimmed. */
  check?: (() => void) | undefined;
}

const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** The wheel's target for a screen, or for the session (`null`). */
export function canvasWheelTarget(screen: Screen | null, o: Pick<CanvasVerbsOptions, "sessionName" | "ask" | "open" | "ticket" | "up" | "check">): WheelTarget {
  const actions: Record<VerbId, WheelAction> = {
    ask: { run: () => o.ask(screen) },
    options: { reason: "Options need one element: open a screen and select it" },
    note: { reason: "Notes are pinned to elements: open a screen" },
    ticket: o.ticket ? { run: () => o.ticket!(screen) } : { reason: "Tickets need the Inspa CLI" },
    check: screen ? { reason: "Open the screen to see its design check" } : o.check ? { run: o.check } : { reason: "No changes to check yet" },
    open: screen ? { run: () => o.open(screen) } : o.up ? { run: o.up } : { reason: "Nothing is above the session here" },
  };
  return screen ? { level: "screen", label: screenTitle(screen), actions } : { level: "session", label: o.sessionName, actions };
}

/** Wires `T` and the held `Q`; returns the wheel's layer to render. */
export function useCanvasVerbs(o: CanvasVerbsOptions): ReactNode {
  const live = useRef(o);
  live.current = o;
  const wheel = useWheel({
    target: (_at, under) => {
      const id = under?.closest?.("[data-screen]")?.getAttribute("data-screen");
      // Only over the canvas itself: the top bar, the sidebar and the tools are not "empty canvas".
      if (!id && under && !under.closest?.(".ip-canvas-space")) return null;
      const cur = live.current;
      return canvasWheelTarget(cur.screens.find((s) => s.id === id) ?? null, cur);
    },
  });
  const { hold } = wheel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return;
      const key = e.key.toLowerCase();
      if (key !== "t" && key !== "q") return;
      const cur = live.current;
      if (cur.blocked || typing(e.target) || (e.target as HTMLElement | null)?.closest?.("[role=dialog], [role=menu], [role=listbox]")) return;
      if (key === "q") {
        e.preventDefault();
        hold();
      } else if (cur.ticket && !e.repeat) {
        e.preventDefault();
        cur.ticket(cur.selected ?? null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hold]);
  return wheel.layer;
}

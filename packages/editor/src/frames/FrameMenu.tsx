/**
 * The frame menu (FR-11; master doc › E04 Frames, anatomy callout 5 and the "Every part, specified" row): a ⋯ chip at
 * the end of the header, shown on header hover (frame-menu.css), and a right-click anywhere on the header, at any
 * zoom (the right-click and the menu live in `FrameMenuHost`, which every header mounts even where its chips hide).
 * Both open the same rows (menuItems.ts), on the kit's .v-menu. One frame menu is open at a time.
 *
 * The menu follows the hand-built pattern of popovers.tsx: Escape closes it and gives focus back to the chip; a press
 * outside closes it. It is drawn in a portal into the editor's root (so its theme applies), at screen size under the chip, so the camera's zoom never scales it.
 *
 * Focus calls the canvas's own F flight (#405, Canvas.tsx): it selects the frame and hands the canvas an F, so F is
 * bound in one place only. Every other row calls its `FrameCommands` slot.
 *
 * The Fidelity row (FR-18; master doc › E15, and E04's FR-11 row "Fidelity ⇧F") is the frame-size `.v-dial`: Lo-fi,
 * Mid and Real as three `menuitemradio`s in a group, the level the frame shows checked (its own, else the canvas's).
 * Picking one sets this frame's level (`setFidelity`, a view only) and keeps the menu open, so the levels can be
 * compared in place; ← → move between them. The same dial sits in the header of a frame set off Real
 * (drafts/FidelityDial.tsx), and ⇧F cycles the selected frame.
 *
 * It joins every header through `registerFrameChip` when this module loads, at order 90 (the last chip).
 */
import { FIDELITIES, FIDELITY_LABELS, fidelityOf, type Fidelity } from "@inspa/kit/fidelity";
import { useCanvasFidelity } from "./fidelity.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Frame } from "../doc.js";
import { useFrameLock } from "../overlay/frame-lock.js";
import { OverlayContext } from "../overlay/selection.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip, type FrameChip } from "./FrameHeader.js";
import { isTextField } from "../keys.js";
import { FRAME_MENU_LABEL, frameMenuItems, isReloadKey, type FrameMenuItem, type FrameMenuItemId } from "./menuItems.js";

export { frameMenuItems, type FrameMenuItem };
import "@inspa/kit/menu.css";
import "./frame-menu.css";

/** Hand the canvas an F for the selected frame: the flight stays bound in Canvas.tsx only. */
function fly() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", bubbles: true }));
}

/** The ⋯ glyph, drawn (not typed) so the header's text stays the name and route. 16-unit grid, in currentColor. */
function More() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  );
}

/** The one open frame menu, if any, and where: the ⋯ chip opens it under itself, a right-click at the pointer. */
const openMenu = createStore<{ open: { id: string; x: number; y: number } | null }>(() => ({ open: null }));
const setOpen = (open: { id: string; x: number; y: number } | null) => openMenu.setState({ open });
const useOpen = (id: string) => useStore(openMenu, (s) => (s.open?.id === id ? s.open : null));

export function FrameMenuChip({ frame }: { frame: Frame }) {
  const chip = useRef<HTMLButtonElement>(null);
  const at = useOpen(frame.id);
  const toggle = () => {
    if (at) return setOpen(null);
    const r = chip.current?.getBoundingClientRect();
    if (r) setOpen({ id: frame.id, x: r.left, y: r.bottom + 4 });
  };

  return (
    <button
      ref={chip}
      type="button"
      className="v-chip ed-fmenu-chip"
      aria-label={FRAME_MENU_LABEL}
      aria-haspopup="menu"
      aria-expanded={at ? true : undefined}
      data-open={at ? "" : undefined}
      data-testid="editor-frame-menu-chip"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={toggle}
    >
      <More />
    </button>
  );
}

/**
 * Mounted in every header at every size (the chip slot's `Host`): a right-click anywhere on the header opens the
 * menu at the pointer, even where the header drops its menu chip (under 260 px of frame on screen, FR-2).
 */
export function FrameMenuHost({ frame }: { frame: Frame }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const at = useOpen(frame.id);
  const id = frame.id;

  useEffect(() => {
    const head = anchor.current?.closest<HTMLElement>(".v-fh");
    if (!head) return;
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOpen({ id, x: e.clientX, y: e.clientY });
    };
    head.addEventListener("contextmenu", onContext);
    return () => head.removeEventListener("contextmenu", onContext);
  }, [id]);
  // ⌘R (the menu's Reload) reloads this frame alone when it is the one selected frame and the keyboard is free (not
  // a text field, not another menu). Otherwise the key stays the browser's.
  const view = useViewApi();
  const reload = useFrameCommands().reload;
  const live = !!frame.src;
  useEffect(() => {
    if (!reload || !live) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isReloadKey(e) || isTextField(e.target)) return;
      if ((e.target as Element | null)?.closest?.('[role="menu"], [role="dialog"]')) return;
      const v = view.getState();
      if (v.selected !== id || v.selection.length !== 1) return;
      e.preventDefault();
      reload(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, live, reload, view]);
  // A header that goes away takes its open menu with it.
  useEffect(
    () => () => {
      if (openMenu.getState().open?.id === id) setOpen(null);
    },
    [id],
  );

  const chip = () => anchor.current?.closest(".v-fh")?.querySelector<HTMLElement>(".ed-fmenu-chip") ?? null;
  const close = useCallback((refocus: boolean) => {
    setOpen(null);
    // Focus goes back to ⋯ when it is there; a right-click where it hides leaves focus where it was.
    if (refocus) anchor.current?.closest(".v-fh")?.querySelector<HTMLElement>(".ed-fmenu-chip")?.focus();
  }, []);

  return (
    <>
      <span ref={anchor} style={{ display: "none" }} aria-hidden="true" />
      {at && <FrameMenu frame={frame} at={at} onClose={close} opener={chip()} host={anchor.current?.closest<HTMLElement>("[data-editor]") ?? document.body} />}
    </>
  );
}

function FrameMenu({
  frame,
  at,
  onClose,
  opener,
  host,
}: {
  frame: Frame;
  at: { x: number; y: number };
  onClose: (refocus: boolean) => void;
  /** The chip that opened it: a press on it toggles the menu itself. Any other press, another frame's chip too, closes it. */
  opener: HTMLElement | null;
  host: HTMLElement;
}) {
  // OV-11: Lock from agents locks the frame's root element through the overlay's lock path when the host gives no slot.
  const { commands, locked } = useFrameLock(useFrameCommands(), frame.id, frame.name);
  const facts = useFrameFacts(frame.id);
  const shownLevel = fidelityOf(facts?.fidelity, useCanvasFidelity());
  const simple = useView((s) => s.depth === "simple");
  const shipCode = useView((s) => s.shipCode);
  const view = useViewApi();
  const menu = useRef<HTMLDivElement>(null);
  const hostCommands = useCommands();
  // OV-14: Interact is the overlay store's (the editor provides it above the canvas). A canvas mounted without one has
  // no Interact, so the row stays disabled there.
  const overlay = useContext(OverlayContext);
  const items = frameMenuItems(commands, {
    simple,
    ship: shipCode,
    explore: facts?.kind === "explore" || !!facts?.proposal,
    exploreDraft: facts?.kind === "explore" && !facts?.proposal,
    live: !!frame.src,
    exportImage: !!hostCommands.tools?.exportImage,
    locked,
    interact: !!overlay,
  });

  // Keep the menu on screen: flip it left or up when it would run off the window.
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = at.x + r.width > window.innerWidth - 8 ? Math.max(8, window.innerWidth - 8 - r.width) : at.x;
    const y = at.y + r.height > window.innerHeight - 8 ? Math.max(8, window.innerHeight - 8 - r.height) : at.y;
    setPos({ x, y });
    el.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    };
    const onDown = (e: PointerEvent) => {
      if (menu.current?.contains(e.target as Node)) return;
      if (opener?.contains(e.target as Node)) return;
      onClose(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose, opener]);

  const inSelection = (id: string): string[] => {
    const sel = view.getState().selection;
    return sel.includes(id) ? [...sel] : [id];
  };

  const run = (item: FrameMenuItem) => {
    if (item.disabled) return;
    const id = frame.id;
    const act: Partial<Record<FrameMenuItemId, () => void>> = {
      focus: () => {
        view.getState().select(id);
        fly();
      },
      // OV-14: Interact on this frame. Select it first, so ⌘⇧S (FR-10) and the banner's V act on the frame the menu was for.
      interact: () => {
        view.getState().select(id);
        overlay?.getState().setInteract(true);
      },
      // FR-17: the Share popover for this frame; a frame in the selection shares the whole selection.
      shareLink: () => {
        if (!view.getState().selection.includes(id)) view.getState().select(id);
        view.getState().open("share");
      },
      // A frame in the selection takes the whole selection with it (one window each); any other frame goes alone.
      openInChrome: () => commands.openInChrome?.(inSelection(id)),
      copyUrl: () => commands.copyUrl?.(id),
      compareWithMain: () => commands.compareWithMain?.(id),
      // The same: a frame in the selection takes the whole selection.
      critDeck: () => view.getState().openTool({ kind: "crit", ids: inSelection(id) }),
      exportImage: () => view.getState().openTool({ kind: "export", ids: inSelection(id) }),
      duplicateAsDraft: () => commands.duplicateAsDraft?.(id),
      reload: () => commands.reload?.(id),
      makeReal: () => (facts?.kind === "explore" && !facts?.proposal ? commands.makeReal?.(id, "draft") : commands.makeReal?.(id)),
      makeRealPage: () => commands.makeReal?.(id, "route"),
      lockFromAgents: () => commands.lockFromAgents?.(id),
      remove: () => commands.remove?.(id),
    };
    // Focus and Interact hand the keyboard to the canvas (F's flight; V back to Select), so focus doesn't go back to ⋯.
    onClose(item.id !== "focus" && item.id !== "interact");
    act[item.id]?.();
  };

  // FR-18: a level from the Fidelity row's dial. The menu stays open, so the person sees the frame change under it.
  // Like the header's dial, a pick is the frame's own level even when it equals the canvas's, so it stays put when
  // the canvas dial moves.
  const pickFidelity = (level: Fidelity) => commands.setFidelity?.(frame.id, level);
  // ← → move between the dial's levels (wrapping); ↵ and Space pick, as the buttons' own click.
  const onDialKey = (e: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const i = radios.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    radios[(i + (e.key === "ArrowRight" ? 1 : radios.length - 1)) % radios.length]?.focus();
  };

  // ↑ ↓ move between the live rows (the dial's levels count as rows); Home and End go to the ends.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];
    if (!rows.length) return;
    const i = rows.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowDown") next = rows[(i + 1) % rows.length];
    else if (e.key === "ArrowUp") next = rows[(i - 1 + rows.length) % rows.length];
    else if (e.key === "Home") next = rows[0];
    else if (e.key === "End") next = rows[rows.length - 1];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return createPortal(
    <div
      ref={menu}
      className="v-menu ed-fmenu"
      role="menu"
      aria-label={`${frame.name} menu`}
      data-testid="editor-frame-menu"
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
      // A portal still bubbles React events up its React tree (the header, the frame, the canvas): keep them here.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {items.map((item) => (
        <div key={item.id} role="none" className="ed-fmenu-row">
          {item.sep && <div className="v-sep" role="separator" />}
          {item.id === "fidelity" ? (
            <div
              role="group"
              aria-label={item.label}
              className={`v-li ed-fmenu-fidelity${item.disabled ? " v-li--dim" : ""}`}
              aria-disabled={item.disabled ? true : undefined}
              title={item.title}
              data-item={item.id}
            >
              <span aria-hidden="true">{item.label}</span>
              <span className="v-dial" data-testid="editor-fmenu-dial" onKeyDown={onDialKey}>
                {FIDELITIES.map((l) => (
                  <button
                    key={l}
                    type="button"
                    role="menuitemradio"
                    aria-checked={l === shownLevel}
                    aria-disabled={item.disabled ? true : undefined}
                    tabIndex={-1}
                    data-testid={`editor-fmenu-fidelity-${l}`}
                    onClick={() => !item.disabled && pickFidelity(l)}
                  >
                    {FIDELITY_LABELS[l]}
                  </button>
                ))}
              </span>
              {item.keys && (
                <span className="k2">
                  <kbd>{item.keys}</kbd>
                </span>
              )}
            </div>
          ) : (
            <div
              role="menuitem"
              tabIndex={-1}
              className={`v-li${item.disabled ? " v-li--dim" : ""}${item.danger ? " ed-fmenu-danger" : ""}`}
              aria-disabled={item.disabled ? true : undefined}
              title={item.title}
              data-item={item.id}
              onClick={() => run(item)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  run(item);
                }
              }}
            >
              <span>{item.label}</span>
              {item.keys && (
                <span className="k2">
                  <kbd>{item.keys}</kbd>
                </span>
              )}
            </div>
          )}
        </div>
      ))}
    </div>,
    host,
  );
}

export const FRAME_MENU_CHIP: FrameChip = { id: "menu", order: 90, kind: "other", Chip: FrameMenuChip, Host: FrameMenuHost };

registerFrameChip(FRAME_MENU_CHIP);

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
 * While the header has no room for the size and theme chips (under 440 px of frame on screen), the menu leads with
 * Size and Theme (#1412): each opens that chip's own menu (SizeRows, ThemeRows) where the frame menu was.
 *
 * It joins every header through `registerFrameChip` when this module loads, at order 90 (the last chip).
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Frame } from "../doc.js";
import { useFrameLock } from "../overlay/frame-lock.js";
import { OverlayContext } from "../overlay/selection.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import { useFrameSlow } from "./dataWrites.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip, useChipTone, type FrameChip } from "./FrameHeader.js";
import { headerMode, sizeThemeInMenu } from "./header.js";
import { ChipMenu, SizeRows } from "./SizeChip.js";
import { hasThemeChip, sizeChipLine, themeLabel } from "./sizes.js";
import { ThemeRows } from "./ThemeChip.js";
import { isTextField } from "../keys.js";
import { tip } from "../surfaces/tips.js";
import { can } from "../people/roles.js";
import { commentTargetOf } from "../people/target.js";
import { useRole } from "../people/useRole.js";
import { usePresence } from "../sheets/Sheet.js";
import { useLiquid } from "../useLiquid.js";
import { GlideHover } from "../surfaces/GlideHover.js";
import { canMutateWhileViewing } from "../history/readOnly.js";
import { toast } from "../surfaces/toasts.js";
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
const openMenu = createStore<{
  open: { id: string; x: number; y: number } | null;
}>(() => ({ open: null }));
const setOpen = (open: { id: string; x: number; y: number } | null) => openMenu.setState({ open });
const useOpen = (id: string) => useStore(openMenu, (s) => (s.open?.id === id ? s.open : null));

export function FrameMenuChip({ frame }: { frame: Frame }) {
  const view = useViewApi();
  const tone = useChipTone();
  const chip = useRef<HTMLButtonElement>(null);
  const at = useOpen(frame.id);
  const toggle = () => {
    const ro = canMutateWhileViewing(!!view.getState().historyViewing, "frameMenu");
    if (!ro.ok) return toast(ro.reason);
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
      {...tip(FRAME_MENU_LABEL)}
      aria-haspopup="menu"
      aria-expanded={at ? true : undefined}
      data-open={at ? "" : undefined}
      data-testid="editor-frame-menu-chip"
      data-tone={tone}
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
  const open = useOpen(frame.id);
  // V3-01 M4: a dismissed menu leaves on the 120 ms fade, so it stays mounted (closing, inert) through it, reduced
  // motion included (M8).
  const { shown: at, closing } = usePresence(open);
  const id = frame.id;
  // #1412: Size or Theme picked from this menu opens that chip's own menu where this one was.
  const [sub, setSub] = useState<{ kind: "size" | "theme"; at: { x: number; y: number } } | null>(null);
  const simple = useView((s) => s.depth === "draft");
  const width = useFrameFacts(id)?.viewport ?? frame.w;

  useEffect(() => {
    const head = anchor.current?.closest<HTMLElement>(".v-fh");
    if (!head) return;
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const ro = canMutateWhileViewing(!!view.getState().historyViewing, "frameMenu");
      if (!ro.ok) return toast(ro.reason);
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
  const closeSub = useCallback(
    (refocus: boolean) => {
      setSub(null);
      close(refocus);
    },
    [close],
  );
  const openSub = useCallback((kind: "size" | "theme", where: { x: number; y: number }) => {
    setOpen(null);
    setSub({ kind, at: where });
  }, []);

  return (
    <>
      <span ref={anchor} style={{ display: "none" }} aria-hidden="true" />
      {at && (
        <FrameMenu
          frame={frame}
          at={at}
          closing={closing}
          onClose={close}
          onSub={openSub}
          opener={chip()}
          host={anchor.current?.closest<HTMLElement>("[data-editor]") ?? document.body}
        />
      )}
      {sub && (
        <ChipMenu
          label={`${frame.name} ${sub.kind}`}
          at={sub.at}
          opener={chip() ?? anchor.current}
          onClose={closeSub}
          testId={sub.kind === "size" ? "editor-frame-size-menu" : "editor-frame-theme-menu"}
        >
          {sub.kind === "size" ? <SizeRows frame={frame} width={width} simple={simple} close={closeSub} /> : <ThemeRows frame={frame} close={closeSub} />}
        </ChipMenu>
      )}
    </>
  );
}

function FrameMenu({
  frame,
  at,
  closing,
  onClose,
  onSub,
  opener,
  host,
}: {
  frame: Frame;
  at: { x: number; y: number };
  /** Playing its exit fade: it takes no input and no keys. */
  closing: boolean;
  onClose: (refocus: boolean) => void;
  /** Size or Theme was picked: open that chip's menu at `where` (this menu's place) in place of this one. */
  onSub: (kind: "size" | "theme", where: { x: number; y: number }) => void;
  /** The chip that opened it: a press on it toggles the menu itself. Any other press, another frame's chip too, closes it. */
  opener: HTMLElement | null;
  host: HTMLElement;
}) {
  // OV-11: Lock from agents locks the frame's root element through the overlay's lock path when the host gives no slot.
  const { commands, locked } = useFrameLock(useFrameCommands(), frame.id, frame.name);
  const facts = useFrameFacts(frame.id);
  const slow = useFrameSlow(frame.id);
  const simple = useView((s) => s.depth === "draft");
  const shipCode = useView((s) => s.shipCode);
  const view = useViewApi();
  const menu = useRef<HTMLDivElement>(null);
  const hostCommands = useCommands();
  const role = useRole();
  // OV-14: Interact is the overlay store's (the editor provides it above the canvas). A canvas mounted without one has
  // no Interact, so the row stays disabled there.
  const overlay = useContext(OverlayContext);
  // #1412: the header's own rule says whether its size and theme chips are showing; when not, the menu carries them.
  const inMenu = useView((s) => sizeThemeInMenu(headerMode(frame.w * s.camera.zoom, s.camera.zoom, s.depth === "draft").chips));
  const viewports = useAppViewports();
  const items = frameMenuItems(commands, {
    simple,
    ship: shipCode,
    explore: facts?.kind === "explore" || !!facts?.proposal,
    exploreDraft: facts?.kind === "explore" && !facts?.proposal,
    draft: facts?.kind === "draft" && !facts?.take,
    live: !!frame.src,
    exportImage: !!hostCommands.tools?.exportImage,
    comment: !!hostCommands.panels?.addNote && can(role, "comment"),
    locked,
    slow,
    interact: !!overlay,
    ...(facts?.exploreSet ? { exploreSet: facts.exploreSet } : {}),
    ...(facts?.origin ? { origin: facts.origin } : {}),
    // The chips' own words; Theme only where the theme chip would show (a dark mode, not a draft: ThemeChip.tsx).
    ...(inMenu ? { size: sizeChipLine(facts?.viewport ?? frame.w, simple) } : {}),
    ...(inMenu && hasThemeChip(viewports) && !frame.draft ? { theme: themeLabel(facts?.theme ?? "system") } : {}),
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
  // It unfolds from the point it opened at (V3-01 Motion, liquid.enter on glide), after it is placed above: liquid owns
  // its data-state and data-motion. It leaves on the 120 ms fade toward that point (liquid.exit) while `closing`.
  useLiquid(menu, closing, { spring: "glide", origin: "0 0" });

  useEffect(() => {
    if (closing) return;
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
  }, [onClose, opener, closing]);

  const inSelection = (id: string): string[] => {
    const sel = view.getState().selection;
    return sel.includes(id) ? [...sel] : [id];
  };

  const run = (item: FrameMenuItem) => {
    if (item.disabled) return;
    const id = frame.id;
    if (item.id === "size" || item.id === "theme") return onSub(item.id, pos);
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
      comment: () => view.getState().openComment(commentTargetOf({ frame: { id, name: frame.name } })),
      critDeck: () => view.getState().openTool({ kind: "crit", ids: inSelection(id) }),
      exportImage: () => view.getState().openTool({ kind: "export", ids: inSelection(id) }),
      duplicateAsDraft: () => commands.duplicateAsDraft?.(id),
      reload: () => commands.reload?.(id),
      makeReal: () => (facts?.kind === "explore" && !facts?.proposal ? commands.makeReal?.(id, "draft") : commands.makeReal?.(id)),
      // SR-8: Replace <screen> puts it onto the screen it was made beside; beside one, the page row is a new screen.
      makeRealOnto: () => commands.makeReal?.(id, "route"),
      makeRealPage: () => commands.makeReal?.(id, facts?.origin ? "new" : "route"),
      slowData: () => commands.setDataSlow?.(id, !slow),
      lockFromAgents: () => commands.lockFromAgents?.(id),
      remove: () => commands.remove?.(id),
      throwAwaySet: () => commands.throwAwaySet?.(id),
    };
    // Focus and Interact hand the keyboard to the canvas (F's flight; V back to Select), so focus doesn't go back to ⋯.
    onClose(item.id !== "focus" && item.id !== "interact");
    act[item.id]?.();
  };

  // ↑ ↓ move between the live rows; Home and End go to the ends.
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
      data-surface="menu"
      inert={closing || undefined}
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
      {/* V3-11 SF-2, M7: one highlight that glides between the rows (rows keep no hover fill of their own). */}
      <GlideHover rows="[role=menuitem]" name="menu-hover" />
      {items.map((item) => (
        <div key={item.id} role="none" className="ed-fmenu-row">
          {item.sep && <div className="v-sep" role="separator" />}
          <div
            role="menuitem"
            tabIndex={-1}
            className={`v-li${item.disabled ? " v-li--dim" : ""}${item.danger ? " ed-fmenu-danger" : ""}`}
            aria-disabled={item.disabled ? true : undefined}
            aria-haspopup={item.submenu ? "menu" : undefined}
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
            {item.hint && <span className="r">{item.hint}</span>}
            {item.keys && (
              <span className="k2">
                <kbd>{item.keys}</kbd>
              </span>
            )}
          </div>
        </div>
      ))}
    </div>,
    host,
  );
}

export const FRAME_MENU_CHIP: FrameChip = {
  id: "menu",
  order: 90,
  kind: "other",
  Chip: FrameMenuChip,
  Host: FrameMenuHost,
};

registerFrameChip(FRAME_MENU_CHIP);

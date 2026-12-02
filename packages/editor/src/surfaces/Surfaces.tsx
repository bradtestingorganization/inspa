/**
 * The transient surfaces of the new editor (master doc › E12 Surfaces), drawn with the kit's classes
 * (@inspa/kit/surfaces.css, menu.css):
 *
 * - **Banner** (SF-6): the one banner that is true right now, top centre between the islands, from the session's
 *   `banners` signals by priority (banners.ts).
 * - **Toasts** (SF-4): bottom left, newest last, three at most; the pointer on the stack pauses every timer.
 * - **Context menu** (SF-3): opened by `openMenu` at the pointer with a registered target's items; type to filter,
 *   arrows walk, ↵ runs, Esc closes it alone (it stops there, so an open island popover stays) and focus goes back.
 *
 * Motion (master doc › V3-01 Motion): a toast and the banner arrive on their own, so they enter on liquid's soft spring
 * (`useLiquid`, data-state/data-motion); reduced motion makes that the 120 ms fade. Both leave on the 120 ms fade
 * (useLeaving), reduced motion included. The menu scales .97 → 1 and fades
 * from the pointer corner in 80 ms, with no animation when a second menu replaces the first.
 */
import "@inspa/kit/surfaces.css";
import "@inspa/kit/menu.css";
import "./surfaces.css";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { useSession, useView, useViewApi } from "../stores.js";
import { useLiquid } from "../useLiquid.js";
import { useLeaving } from "./useLeaving.js";
import { escEndsViewing } from "../history/viewingKeys.js";
import { pickBanner, sessionSignals } from "./banners.js";
import { filterItems, menuItems, stepIndex, withSeparators, type MenuItem, type MenuTarget } from "./menu.js";
import { createSurfaceStack } from "./stack.js";
import { toasts } from "./toasts.js";
import { TOASTS_BOTTOM, toastsBottom } from "./toastPlace.js";
import { tip } from "./tips.js";
import { ConfirmDialog, DropOverlay, SystemNotifications } from "./Overlays.js";
import { Tooltips } from "./Tooltips.js";

/** The open surfaces of this page (one of each kind; Esc closes the top one). */
export const surfaces = createSurfaceStack();

interface OpenMenu {
  target: MenuTarget;
  x: number;
  y: number;
  context?: unknown;
}

/** Opens `target`'s menu at a point in the window; it replaces any open menu. Nothing opens when it has no items. */
export function openMenu(target: MenuTarget, x: number, y: number, context?: unknown): boolean {
  if (!menuItems(target, context).length) return false;
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  surfaces.open<OpenMenu>("menu", { target, x, y, context }, opener);
  return true;
}

function useOpen<T>(kind: "menu"): T | null {
  const get = () => (surfaces.get(kind)?.value as T | undefined) ?? null;
  return useSyncExternalStore(surfaces.subscribe, get, get);
}

export function Surfaces() {
  return (
    <>
      <BannerSlot />
      <Toasts />
      <ContextMenu />
      <ConfirmDialog />
      <DropOverlay />
      <SystemNotifications />
      <Tooltips />
    </>
  );
}

function BannerSlot() {
  const signals = useSession((s) => s.banners);
  const appState = useSession((s) => s.app.state);
  const following = useSession((s) => s.people.find((p) => p.id === s.following)?.name ?? null);
  // Viewing a History step (V3-10 / SF-10): "Viewing 1 turn ago · read-only" (or "Viewing 13:30").
  const viewingObj = useView((s) => s.historyViewing);
  const viewingLabel = viewingObj
    ? viewingObj.turnsAgo !== undefined && viewingObj.turnsAgo > 0
      ? viewingObj.turnsAgo === 1
        ? "1 turn ago · read-only"
        : `${viewingObj.turnsAgo} turns ago · read-only`
      : viewingObj.at
    : null;
  const view = useViewApi();
  const banner = pickBanner({
    ...sessionSignals({ banners: signals, app: { state: appState } }, following),
    ...(viewingLabel ? { viewing: viewingLabel } : {}),
  });
  // Esc while viewing (SF-6): Back to now, only while the Viewing banner is the one showing (a build broken or Following
  // banner outranks it and keeps its own Esc), and unless a sheet, popover or menu is above it or you are typing. It is
  // caught before the canvas, so the same Esc doesn't also clear the selection, and focus goes back to the History button
  // (the sheet you came from closed when viewing began).
  const showsViewing = banner?.kind === "viewing";
  useEffect(() => {
    if (!showsViewing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const s = view.getState();
      const state = {
        viewing: s.historyViewing,
        sheet: s.sheet,
        popover: s.popover,
        toolSheet: s.tool,
        surfaceOpen: surfaces.top() !== null,
      };
      if (e.defaultPrevented || !escEndsViewing(e.key, state, e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      s.viewStep(null);
      document.querySelector<HTMLElement>('[data-testid="editor-steps"]')?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [showsViewing, view]);
  // The banner that stops being true leaves on the fade while the next one (if any) enters in the same place.
  const shown = useLeaving(banner ? [banner] : [], (b) => b.kind);
  if (!shown.length) return null;
  return (
    <div className="ed-banner-slot">
      {shown.map(({ item: b, closing }) => (
        <Soft
          key={b.kind}
          closing={closing}
          className={`v-banner v-banner--${b.tone}`}
          role={closing ? undefined : "status"}
          data-testid={closing ? "editor-banner-leaving" : "editor-banner"}
          data-surface="banner"
          data-kind={b.kind}
        >
          {b.kind === "viewing" && !closing ? <span data-testid="history-viewing">{b.text}</span> : b.text}
          {b.kind === "viewing" && (
            <button
              type="button"
              onClick={() => view.getState().viewStep(null)}
              aria-keyshortcuts="Escape"
              {...tip("Back to now", "Esc")}
              data-testid={closing ? undefined : "history-back-to-now"}
            >
              Back to now
            </button>
          )}
        </Soft>
      ))}
    </div>
  );
}

/**
 * A surface that arrives on its own (V3-01 › soft: a toast, the banner): a span that enters on liquid's soft spring when
 * it mounts and, once its store drops it (the toast timer and the banner signal own its life), leaves on the 120 ms
 * fade while `closing` (useLeaving keeps it that long): inert, hidden from assistive tech, under a `-leaving` test id
 * so the one that is there stays the only `editor-toast` / `editor-banner` of its kind.
 */
function Soft({
  children,
  closing = false,
  ...props
}: {
  children: ReactNode;
  closing?: boolean;
  className: string;
  role?: string | undefined;
  "data-testid": string;
  "data-kind"?: string;
  "data-surface": "toast" | "banner";
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLiquid(ref, closing, { spring: "soft" });
  return (
    <span ref={ref} {...props} inert={closing || undefined} aria-hidden={closing || undefined}>
      {children}
    </span>
  );
}

function Toasts() {
  const now = useSyncExternalStore(toasts.subscribe, toasts.list, toasts.list);
  const list = useLeaving(now, (t) => t.id);
  const ref = useRef<HTMLDivElement>(null);
  useClearOfComposer(ref, list.length > 0);
  if (!list.length) return null;
  return (
    <div
      ref={ref}
      className="v-toasts ed-toasts"
      role="status"
      aria-live="polite"
      data-testid="editor-toasts"
      onPointerEnter={() => toasts.pause()}
      onPointerLeave={() => toasts.resume()}
    >
      {list.map(({ item: t, closing }) => (
        <Soft key={t.id} closing={closing} className="v-toast ed-toast" data-surface="toast" data-testid={closing ? "editor-toast-leaving" : "editor-toast"}>
          {t.text}
          {t.undo ? (
            <button type="button" onClick={() => toasts.undo(t.id)}>
              Undo
            </button>
          ) : null}
          {t.action ? (
            <button type="button" onClick={() => toasts.act(t.id)} data-testid={closing ? undefined : "editor-toast-action"}>
              {t.action.label}
            </button>
          ) : null}
        </Soft>
      ))}
    </div>
  );
}

/**
 * SF-4: the stack never sits over the composer. The composer grows upward as it expands (an attachment, a target chip,
 * more lines, its suggestions list), and moves when panels open, so its box, its wrap (which grows when the list
 * mounts), the stack and the window are watched; when the stack shares columns with the box or the list it rises above
 * them (toastPlace.ts). Observers only: no per-frame loop.
 */
function useClearOfComposer(ref: { current: HTMLDivElement | null }, shown: boolean) {
  useLayoutEffect(() => {
    const stack = ref.current;
    if (!shown || !stack) return;
    const host = (stack.offsetParent as HTMLElement | null) ?? stack.parentElement;
    if (!host) return;
    const place = () => {
      // The box and, while it shows, its suggestions list above it: both are the composer.
      const parts = ["composer", "composer-sugg"]
        .map((id) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.getBoundingClientRect())
        .filter((r): r is DOMRect => !!r && r.width > 0);
      const s = stack.getBoundingClientRect();
      const bottom = toastsBottom({
        hostBottom: host.getBoundingClientRect().bottom,
        stack: { left: s.left, right: s.right },
        composer: parts.length
          ? {
              left: Math.min(...parts.map((r) => r.left)),
              right: Math.max(...parts.map((r) => r.right)),
              top: Math.min(...parts.map((r) => r.top)),
            }
          : null,
      });
      // A lift by transform, so the move animates without layout (docs/polish.md).
      stack.style.setProperty("--ed-toasts-lift", `${bottom - TOASTS_BOTTOM}px`);
    };
    place();
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    watch?.observe(stack);
    for (const id of ["composer", "composer-wrap"]) {
      const el = host.querySelector(`[data-testid="${id}"]`);
      if (el) watch?.observe(el);
    }
    window.addEventListener("resize", place);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [ref, shown]);
}

const MENU_LABEL: Record<string, string> = {
  canvas: "Canvas menu",
  "rail-row": "Screen menu",
  "layers-row": "Layer menu",
  "flows-row": "Flow menu",
  "decision-row": "Decision menu",
  "library-card": "Component menu",
  note: "Note menu",
};
const MENU_W = 248;
const MENU_ROW = 28;

function ContextMenu() {
  const open = useOpen<OpenMenu>("menu");
  const last = useRef<OpenMenu | null>(null);
  const swapped = open !== null && last.current !== null && last.current !== open;
  useEffect(() => {
    last.current = open;
  }, [open]);
  if (!open) return null;
  return <MenuBody key={`${open.target}:${open.x}:${open.y}`} open={open} animate={!swapped} />;
}

function MenuBody({ open, animate }: { open: OpenMenu; animate: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(-1);
  const all = menuItems(open.target, open.context);
  const shown = filterItems(all, query);
  const rows = withSeparators(shown, all);

  // Inside the window: flip left or up from the pointer when it would run off.
  const h = all.length * MENU_ROW + 48;
  const left = open.x + MENU_W > window.innerWidth - 8 ? Math.max(8, open.x - MENU_W) : open.x;
  const top = open.y + h > window.innerHeight - 8 ? Math.max(8, open.y - h) : open.y;
  const origin = `${left < open.x ? "right" : "left"} ${top < open.y ? "bottom" : "top"}`;
  // A flipped menu is anchored by its far edge at the pointer, so its real size (not the estimate) decides where it sits.
  const place: React.CSSProperties = top < open.y && open.y - h >= 8 ? { bottom: window.innerHeight - open.y, left } : { top, left };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (!animate) return;
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [animate]);

  // A press anywhere else closes it, with no refocus (the press put focus where it wanted).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      surfaces.close("menu");
    };
    const onScroll = () => surfaces.close("menu");
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onScroll);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onScroll);
    };
  }, []);

  const run = (item: MenuItem | undefined) => {
    if (!item) return;
    surfaces.close("menu", true);
    item.run?.();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      // Esc closes only the top surface: it stops here, so an island popover under it stays open.
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery("");
        setAt(-1);
      } else surfaces.closeTop();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setAt((i) => stepIndex(i, shown.length, e.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      run(shown[at < 0 ? 0 : at]);
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      setQuery((q) => q.slice(0, -1));
      setAt(-1);
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type to filter; the canvas's own keys never see these.
      e.preventDefault();
      e.stopPropagation();
      setQuery((q) => q + e.key);
      setAt(0);
    }
  };

  return (
    <div
      ref={ref}
      className="v-menu ed-ctx"
      role="menu"
      aria-label={MENU_LABEL[open.target] ?? "Menu"}
      tabIndex={-1}
      data-testid="editor-context-menu"
      data-surface="menu"
      data-target={open.target}
      style={{ ...place, transformOrigin: origin }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      {query ? (
        <span className="v-li v-li--dim ed-ctx-q" data-testid="editor-context-filter">
          {query}
        </span>
      ) : null}
      {rows.length ? (
        rows.map(({ item, sep }, n) => (
          <span key={item.id} style={{ display: "contents" }}>
            {sep ? <span className="v-sep" role="separator" /> : null}
            <button
              type="button"
              role="menuitem"
              className="v-li"
              tabIndex={-1}
              data-testid={`editor-ctx-${item.id}`}
              {...(n === at ? { "data-highlighted": "" } : {})}
              onPointerEnter={() => setAt(n)}
              onClick={() => run(item)}
            >
              {item.label}
              {item.keys ? <span className="k2">{item.keys}</span> : null}
            </button>
          </span>
        ))
      ) : (
        <span className="v-none">Nothing matches</span>
      )}
    </div>
  );
}

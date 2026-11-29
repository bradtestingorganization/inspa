/**
 * The canvas menu (master doc › E03 Canvas, SH-1 "Right-click"): a right-click on the empty canvas opens it at the
 * pointer. In this slice only Fit all works; Paste, Add a draft, Add a note, Arrange by flow and Show connectors are
 * drawn disabled until SF-3 and their slices wire them.
 *
 * Like every menu (docs/polish.md, "Menus, popovers"): it scales from .97 and fades in from the corner it opens at,
 * 80 ms ease-out, and not at all with reduced motion. Focus moves into it; ↑ ↓ walk the items, Escape or a press
 * anywhere outside closes it at once and gives focus back.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface CanvasMenuProps {
  /** Where it opens, in canvas-element px (the pointer). */
  x: number;
  y: number;
  onFit: () => void;
  onClose: () => void;
}

interface Item {
  label: string;
  keys?: string;
  /** What it does, or undefined while its slice is not here (drawn disabled). */
  run?: () => void;
  sep?: boolean;
}

/** Keeps the menu this far inside the window's edges. */
const EDGE = 8;

export function CanvasMenu({ x, y, onFit, onClose }: CanvasMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(typeof document !== "undefined" ? document.activeElement : null);
  const [at, setAt] = useState({ x, y });

  const items: Item[] = [
    { label: "Paste", keys: "⌘V" },
    { label: "Add a draft", keys: "D" },
    { label: "Add a note", keys: "N" },
    { label: "Arrange by flow", sep: true },
    { label: "Fit all", keys: "⇧1", run: onFit },
    { label: "Show connectors", keys: "⇧C" },
  ];

  // Kept inside the window: a menu opened near the right or bottom edge opens up or to the left of the pointer.
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const nx = x + el.offsetWidth + EDGE > parent.clientWidth ? Math.max(EDGE, x - el.offsetWidth) : x;
    const ny = y + el.offsetHeight + EDGE > parent.clientHeight ? Math.max(EDGE, y - el.offsetHeight) : y;
    if (nx !== at.x || ny !== at.y) setAt({ x: nx, y: ny });
    el.dataset.origin = `${nx < x ? "right" : "left"} ${ny < y ? "bottom" : "top"}`;
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    // Measured once, where it opened (`at` is what this sets).
  }, [x, y]);

  useEffect(() => {
    const close = (refocus: boolean) => {
      onClose();
      const b = back.current;
      if (refocus && b instanceof HTMLElement && b.isConnected) b.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === "Tab") {
        // A menu, not a dialog: Tab leaves it, closed.
        close(false);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      close(false);
    };
    const onWheel = (e: WheelEvent) => {
      if (!ref.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[next]!.focus();
  };

  return (
    <div
      ref={ref}
      className="ed-pop ed-ctx"
      role="menu"
      aria-label="Canvas"
      data-testid="editor-canvas-menu"
      style={{ left: at.x, top: at.y }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it) => (
        <div key={it.label} className="ed-ctx-row" role="none">
          {it.sep && <div className="ed-ctx-sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className="ed-ctx-li"
            disabled={!it.run}
            aria-keyshortcuts={it.keys === "⇧1" ? "Shift+1" : undefined}
            title={it.run ? undefined : "Arrives with the canvas menu (SF-3)"}
            onClick={() => {
              it.run?.();
              onClose();
            }}
          >
            {it.label}
            {it.keys && <kbd className="ed-ctx-kbd">{it.keys}</kbd>}
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * The canvas menu (master doc > E12 Surfaces, SF-3, E03 SH-1): a right-click on empty canvas. Add a note, add a draft,
 * Arrange by flow, Fit all, show all connectors. It is the kit's menu (`.v-menu`, `.v-li`), positioned at the pointer and
 * kept inside the window; Escape, a click anywhere else, or choosing an item closes it. Arrow keys move through the items.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface CanvasMenuItem {
  label: string;
  /** The key that does the same, shown on the right. */
  keys: string;
  run: () => void;
  disabled?: boolean;
}

export function CanvasMenu({ at, items, onClose }: { at: { x: number; y: number }; items: CanvasMenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);

  // Kept inside the window: flipped back from the right and bottom edges.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [at.x, at.y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
    all[next]?.focus();
  };

  return (
    <div
      ref={ref}
      className="v-menu ip-canvas-menu"
      role="menu"
      aria-label="Canvas"
      data-testid="canvas-menu"
      style={{ position: "fixed", left: pos.x, top: pos.y, zIndex: "var(--ip-z-popover)" }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          role="menuitem"
          className="v-li"
          disabled={it.disabled}
          onClick={() => {
            onClose();
            it.run();
          }}
        >
          {it.label}
          {it.keys ? (
            <span className="k2">
              <kbd className="ip-kbd">{it.keys}</kbd>
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

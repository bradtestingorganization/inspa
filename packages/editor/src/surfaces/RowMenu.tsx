/** The ⋯ of a row or a card, in the editor and on Home: what can be done with that one thing. The danger rows go last. */
import "@inspa/kit/menu.css";
import "./row-menu.css";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useLiquid } from "../useLiquid.js";

export interface RowMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  /** `opener`: the ⋯, for a dialog to rise from and give the focus back to. */
  run: (opener: HTMLElement | null) => void;
}

export function RowMenu({ label, items, testId, className }: { label: string; items: readonly RowMenuItem[]; testId?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  if (!items.length) return null;
  return (
    <>
      <button
        ref={chip}
        type="button"
        className={`ed-more${className ? ` ${className}` : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="12.5" cy="8" r="1.25" />
        </svg>
      </button>
      {open && <Menu label={label} items={items} chip={chip.current!} onClose={() => setOpen(false)} />}
    </>
  );
}

function Menu({ label, items, chip, onClose }: { label: string; items: readonly RowMenuItem[]; chip: HTMLElement; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Under the ⋯, its right edge on it; above it where there is no room below.
  useLayoutEffect(() => {
    const el = ref.current!;
    const at = chip.getBoundingClientRect();
    const left = Math.min(Math.max(8, at.right - el.offsetWidth), window.innerWidth - el.offsetWidth - 8);
    const below = at.bottom + 4 + el.offsetHeight <= window.innerHeight - 8;
    el.style.left = `${left}px`;
    el.style.top = `${below ? at.bottom + 4 : at.top - 4 - el.offsetHeight}px`;
    el.style.transformOrigin = below ? "100% 0" : "100% 100%";
    el.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [chip]);
  useLiquid(ref, false, { spring: "glide" });
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" && e.key !== "Tab") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
      chip.focus();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !chip.contains(t)) close.current();
    };
    const gone = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("scroll", gone, true);
    window.addEventListener("resize", gone);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("scroll", gone, true);
      window.removeEventListener("resize", gone);
    };
  }, [chip]);
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    const rows = [...ref.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + rows.length, Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    rows[to % rows.length]!.focus();
  };
  return createPortal(
    <div
      ref={ref}
      className="v-menu ed-more-menu"
      role="menu"
      aria-label={label}
      data-surface="menu"
      data-testid="row-menu"
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {items.map((i, n) => (
        <div key={i.id} role="none" className="ed-more-row">
          {i.danger && n > 0 && !items[n - 1]!.danger && <div className="v-sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className="v-li"
            tabIndex={-1}
            data-item={i.id}
            data-danger={i.danger ? "" : undefined}
            onClick={() => {
              onClose();
              i.run(chip.isConnected ? chip : null);
            }}
          >
            {i.label}
          </button>
        </div>
      ))}
    </div>,
    // In a dialog: what is outside one can't be pressed while it is open.
    chip.closest<HTMLElement>("dialog[open], [data-editor], .st-home") ?? document.body,
  );
}

/** The one confirm dialog (master doc › E12 Surfaces, SF-7), of the editor and of Home: `confirm()` resolves true or false. */
import "@inspa/kit/surfaces.css";
import "./confirm.css";
import { liquid, originAt } from "@inspa/kit/motion";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";

export interface ConfirmOptions {
  title: string;
  body?: string;
  /** The action's word ("Reset"), never "OK"; Cancel is always there. */
  action: string;
  danger?: boolean;
  /**
   * Where focus goes back to, and what the dialog rises from, when the control that asked is gone by then (a popover
   * row that closed its popover). Defaults to the focused element.
   */
  opener?: HTMLElement | null;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
  /** Where focus goes back to when it closes (focus returns to where it came from). */
  opener: HTMLElement | null;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Asks the person; one at a time (a second ask answers the first with no). */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const opener = pending?.opener ?? opts.opener ?? (active instanceof HTMLElement && active !== document.body ? active : null);
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => {
    pending = { ...opts, resolve, opener };
    emit();
  });
}

function settle(ok: boolean) {
  const p = pending;
  pending = null;
  emit();
  p?.opener?.focus();
  p?.resolve(ok);
}

/**
 * V3-11 MO-SF-10: the confirm comes from the button that asked (it scales up a little about that button's middle);
 * with no opener on screen it scales about its own. Reduced motion: liquid's fade.
 */
function useConfirmMotion(ref: RefObject<HTMLElement | null>, p: unknown) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !p) return;
    const opener = (p as { opener?: HTMLElement | null }).opener;
    const r = opener?.isConnected ? opener.getBoundingClientRect() : null;
    void liquid.enter(el, { spring: "glide", ...(r && r.width > 0 && r.height > 0 ? { origin: originAt(el, r) } : {}) });
  }, [ref, p]);
}

export function ConfirmDialog() {
  const p = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => pending,
    () => null,
  );
  const box = useRef<HTMLDivElement>(null);
  useConfirmMotion(box, p);
  useEffect(() => {
    if (!p) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        // Two buttons: Tab goes from one to the other, never behind the dialog.
        const [no, yes] = [...(box.current?.querySelectorAll("button") ?? [])];
        e.preventDefault();
        (document.activeElement === no ? yes : no)?.focus();
      }
      if (e.key !== "Escape") return;
      // Esc closes only this, the top surface, at once.
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      settle(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p]);
  if (!p) return null;
  const ask = (
    <div className="ed-confirm-scrim" onPointerDown={() => settle(false)}>
      <div
        ref={box}
        className="v-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ed-confirm-t"
        aria-describedby={p.body ? "ed-confirm-d" : undefined}
        data-testid="editor-confirm"
        data-surface="dialog"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <b className="t" id="ed-confirm-t">
          {p.title}
        </b>
        {p.body && <p id="ed-confirm-d">{p.body}</p>}
        <div className="a">
          {/* biome-ignore lint/a11y/noAutofocus: a dialog puts focus on its safe choice */}
          <button type="button" onClick={() => settle(false)} data-testid="editor-confirm-cancel" autoFocus>
            Cancel
          </button>
          <button type="button" className={p.danger ? "danger" : "p"} onClick={() => settle(true)} data-testid="editor-confirm-ok">
            {p.action}
          </button>
        </div>
      </div>
    </div>
  );
  // Asked from a dialog, it opens in that: what is outside one can't be pressed while it is open.
  const over = p.opener?.closest<HTMLElement>("dialog[open]");
  return over ? createPortal(ask, over) : ask;
}

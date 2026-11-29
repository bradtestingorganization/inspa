/**
 * The surfaces rule (master doc › E12 Surfaces): one of each kind at a time, Esc closes only the top one, and focus
 * goes back to where it came from. This is the order the open surfaces were opened in; opening a kind that is already
 * open replaces it and puts it on top, keeping the replaced one's opener when no new one is given.
 */
export type SurfaceKind = "popover" | "menu" | "confirm" | "sheet" | "panel";

export interface OpenSurface<T = unknown> {
  kind: SurfaceKind;
  /** What is open (a menu target, a popover name); the stack only compares kinds. */
  value: T;
  /** The element to give focus back to when it closes. */
  opener: { focus: () => void } | null;
}

export interface SurfaceStack {
  open: <T>(kind: SurfaceKind, value: T, opener?: OpenSurface["opener"]) => void;
  /** The surface Esc would close, or null. */
  top: () => OpenSurface | null;
  /** The open surface of a kind, or null. */
  get: (kind: SurfaceKind) => OpenSurface | null;
  /** Esc: closes the top surface only, gives focus back to its opener and returns it (null when none is open). */
  closeTop: () => OpenSurface | null;
  /** Closes a kind wherever it is in the stack; `refocus` gives focus back to its opener. */
  close: (kind: SurfaceKind, refocus?: boolean) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createSurfaceStack(): SurfaceStack {
  let open: OpenSurface[] = [];
  const subs = new Set<() => void>();
  const emit = () => {
    for (const fn of subs) fn();
  };
  return {
    open(kind, value, opener) {
      const was = open.find((s) => s.kind === kind);
      open = [...open.filter((s) => s.kind !== kind), { kind, value, opener: opener ?? was?.opener ?? null }];
      emit();
    },
    top: () => open[open.length - 1] ?? null,
    get: (kind) => open.find((s) => s.kind === kind) ?? null,
    closeTop() {
      const top = open[open.length - 1];
      if (!top) return null;
      open = open.slice(0, -1);
      emit();
      top.opener?.focus();
      return top;
    },
    close(kind, refocus = false) {
      const was = open.find((s) => s.kind === kind);
      if (!was) return;
      open = open.filter((s) => s.kind !== kind);
      emit();
      if (refocus) was.opener?.focus();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

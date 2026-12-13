import type { ReactNode } from "react";
import "./Toast.css";

export interface ToastProps {
  /** Shown while true. Closed, the toast stays in the page and CSS hides it (`[hidden]`), so an exit can play (MO-3, #1888). */
  open: boolean;
  children: ReactNode;
}

/** A short confirmation ("Saved") at the bottom of the window. No motion of its own yet: inspa writes it (MO-3). */
export function Toast({ open, children }: ToastProps) {
  return (
    <div className="toast" role="status" hidden={!open}>
      {children}
    </div>
  );
}

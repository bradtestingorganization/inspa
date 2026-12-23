import type { KeyboardEvent } from "react";

/** A list of row buttons (`data-row`) is walked with ↑ ↓ Home End; ↵ and Space press the row, as on any button. */
export function onRowKeys(e: KeyboardEvent<HTMLElement>): void {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (to === undefined || !rows.length) return;
  e.preventDefault();
  rows[Math.max(0, Math.min(to, rows.length - 1))]!.focus();
}

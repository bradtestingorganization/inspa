/**
 * IN-5 Props (#547): what each row shows, pure so it is unit-tested without React. The host decides what a row writes
 * (packages/ui's instancePropsModel.ts); this file only reads the rows it hands over.
 */
import type { PropInput, PropRow } from "./propsCommands.js";

/** "set in code" rows: a value computed in code, or any row when the call site isn't known. */
export function readOnly(row: PropRow, site: string | null): boolean {
  return site === null || row.kind === "code";
}

/** The value a row shows: what the call site writes, else the component's default, else nothing. */
export function shownValue(row: PropRow): string {
  return row.current?.value ?? row.default ?? "";
}

/** A toggle's state: the call site's, else the component's default. */
export function toggleShown(row: PropRow): boolean {
  return (row.current?.value ?? row.default) === "true";
}

/** A slot's count, the way the board writes it: "2 children", "1 child", "Empty". */
export function slotText(count: number): string {
  if (count <= 0) return "Empty";
  return count === 1 ? "1 child" : `${count} children`;
}

/** ↑ ↓ on a number row: one step, or ten with ⇧. A row that isn't a number yet starts from 0. */
export function stepNumber(text: string, dir: 1 | -1, big = false): string {
  const n = Number(text.trim());
  const base = text.trim() !== "" && Number.isFinite(n) ? n : 0;
  const next = base + dir * (big ? 10 : 1);
  // Keep the decimals the value had (0.1 + 1 is 1.1, not 1.1000000000000001).
  const places = (text.split(".")[1] ?? "").length;
  return places ? next.toFixed(places) : String(next);
}

/** The row as it reads once `input` is applied, before the host's write lands (the optimistic value). */
export function applied(row: PropRow, input: PropInput): PropRow {
  const text = input.kind === "toggle" ? String(input.on) : input.kind === "select" ? input.choice : input.text;
  if (text === "" && input.kind !== "toggle") {
    const { current: _c, ...rest } = row;
    return rest;
  }
  const kind = input.kind === "toggle" ? "boolean" : input.kind === "number" ? "number" : "string";
  return { ...row, current: { name: row.name, kind, value: text, line: row.current?.line ?? 0 } };
}

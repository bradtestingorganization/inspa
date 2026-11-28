/**
 * The six verbs (#1357, ui-revamp §11): what a designer can do to whatever they point at, an
 * element, a screen or the session. One list, as data, for every surface that offers them: the
 * omnibar's rows (Ask and Ticket are its two fixed rows, Options is ⌘↵), the wheel's slices
 * (§11.6) and the context menu.
 *
 * The order is the wheel's: clockwise from the top. It is fixed; a verb that does not apply is
 * dimmed where it is shown, never removed, so positions hold.
 */
import type { IconName } from "../icons.js";

export type VerbId = "ask" | "options" | "note" | "ticket" | "check" | "open";

export interface Verb {
  id: VerbId;
  /** One word: a wheel slice, a menu item. */
  label: string;
  /** The full line: an omnibar row, a tooltip. */
  title: string;
  icon: IconName;
  /** Its key in the omnibar, in `SHORTCUTS` notation (`mod` is ⌘ or Ctrl); absent = no key there. */
  keys?: string;
}

/** How many options "Options" asks for. */
export const OPTIONS_COUNT = 3;

export const VERBS: readonly Verb[] = [
  { id: "ask", label: "Ask", title: "Ask the agent", icon: "ask", keys: "tab" },
  { id: "options", label: "Options", title: `Ask for ${OPTIONS_COUNT} options`, icon: "options", keys: "mod+enter" },
  { id: "note", label: "Note", title: "Pin a note", icon: "note" },
  { id: "ticket", label: "Ticket", title: "Create a ticket from this selection…", icon: "ticket", keys: "t" },
  { id: "check", label: "Check", title: "Show the design check", icon: "check" },
  { id: "open", label: "Open", title: "Go in one level", icon: "open" },
];

export function verb(id: VerbId): Verb {
  return VERBS.find((v) => v.id === id)!;
}

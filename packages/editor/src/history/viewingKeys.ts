/**
 * Esc while viewing a History step (E12 SF-6, SF-10): the "Viewing 13:30 · Back to now" banner is the top layer then,
 * so Esc means Back to now, the way it means Stop on "Following Maya · Esc". Esc still closes only the top thing
 * (E12: "Esc closes the top one and nothing else"): an open sheet, popover or menu takes it first, and so does a text
 * field you are typing in.
 */

export interface ViewingEscState {
  /** The step being viewed, or null when showing now. */
  viewing: unknown;
  /** The open sheet, popover or tool sheet, if any (each one takes Esc before the banner). */
  sheet: unknown;
  popover: unknown;
  toolSheet: unknown;
  /** Whether a surface (menu, confirm, panel) is open on the surface stack. */
  surfaceOpen: boolean;
}

/** True when Esc should end viewing: viewing, nothing above the banner, and Esc wasn't typed into a text field. */
export function escEndsViewing(key: string, s: ViewingEscState, target: EventTarget | null): boolean {
  if (key !== "Escape" || !s.viewing) return false;
  if (s.sheet || s.popover || s.toolSheet || s.surfaceOpen) return false;
  return !isTextField(target);
}

function isTextField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true;
}

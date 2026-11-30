/**
 * Text from elsewhere in the editor put into the composer's input (master doc › E05 Flow, FR-16: a canvas note's
 * Turn into a prompt "attaches its text to the composer"). The composer owns its store, so the canvas reaches it
 * through this one seam instead: the mounted composer listens, appends the text to what is already typed, opens and
 * takes the keyboard. Nothing is sent; the person reads it and sends it.
 */
const listeners = new Set<(text: string) => void>();

/** True while a composer is mounted to take text (a viewer has none: the menu item is left out). */
export const composerListening = (): boolean => listeners.size > 0;

/** Puts `text` into the composer. False (nothing done) when it is blank or no composer is mounted. */
export function attachToComposer(text: string): boolean {
  const t = text.trim();
  if (!t || !listeners.size) return false;
  listeners.forEach((l) => l(t));
  return true;
}

/** The composer's side: called with each attached text. Returns the unsubscribe. */
export function onComposerAttach(l: (text: string) => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** What the input holds after `text` is attached: on a new line after what was typed, or alone. */
export const withAttached = (typed: string, text: string): string => (typed.trim() ? `${typed.replace(/\s+$/, "")}\n${text}` : text);

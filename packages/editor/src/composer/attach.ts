/**
 * Text from elsewhere in the editor put into the composer's input (master doc › E05 Flow, FR-16: a canvas note's
 * Turn into a prompt "attaches its text to the composer"). The composer owns its store, so the canvas reaches it
 * through this one seam instead: the mounted composer listens, appends the text to what is already typed, opens and
 * takes the keyboard. Nothing is sent; the person reads it and sends it.
 */
import { useSyncExternalStore } from "react";

const listeners = new Set<(text: string) => void>();
/** Who wants to know when a composer mounts or unmounts (useComposerListening). */
const watchers = new Set<() => void>();
const changed = () => watchers.forEach((w) => w());

/** True while a composer is mounted to take text (a viewer has none: the menu item is left out). */
export const composerListening = (): boolean => listeners.size > 0;

/** Calls `w` whenever a composer mounts or unmounts. Returns the unsubscribe. */
export function watchComposerListening(w: () => void): () => void {
  watchers.add(w);
  return () => void watchers.delete(w);
}

/**
 * composerListening as React state: a button that puts text into the composer (the build banner's Fix it, the crashed
 * card's Ask to fix) shows only while there is a composer to take it, so a viewer never sees one that does nothing (#1728).
 */
export const useComposerListening = (): boolean => useSyncExternalStore(watchComposerListening, composerListening, composerListening);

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
  changed();
  return () => {
    if (listeners.delete(l)) changed();
  };
}

const fileListeners = new Set<(files: readonly File[]) => void>();

/** E12 SF-8: files dropped on the window (not on the composer) attach to it. False when no composer is mounted. */
export function attachFilesToComposer(files: readonly File[]): boolean {
  if (!files.length || !fileListeners.size) return false;
  fileListeners.forEach((l) => l(files));
  return true;
}

/** The composer's side: called with each batch of dropped files. Returns the unsubscribe. */
export function onComposerFiles(l: (files: readonly File[]) => void): () => void {
  fileListeners.add(l);
  return () => {
    fileListeners.delete(l);
  };
}

/** What the input holds after `text` is attached: on a new line after what was typed, or alone. */
export const withAttached = (typed: string, text: string): string => (typed.trim() ? `${typed.replace(/\s+$/, "")}\n${text}` : text);

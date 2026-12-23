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

/** Opens the chat, which mounts a composer, and what waits for it: set while there is a chat panel to open. */
let opener: (() => void) | undefined;
let waiting: string[] = [];

/** The left panel's side: how the chat is opened for text that comes while it is closed. Returns the unsubscribe. */
export function opensComposer(open: () => void): () => void {
  opener = open;
  changed();
  return () => {
    if (opener !== open) return;
    opener = undefined;
    waiting = [];
    changed();
  };
}

/** True while a composer can take text, mounted or a panel away (a viewer has none: the menu item is left out). */
export const composerListening = (): boolean => listeners.size > 0 || !!opener;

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

/** Puts `text` into the composer, opening the chat when it is closed. False (nothing done) when it is blank or there is no composer. */
export function attachToComposer(text: string): boolean {
  const t = text.trim();
  if (!t || !composerListening()) return false;
  if (!listeners.size) {
    waiting.push(t);
    opener!();
    return true;
  }
  listeners.forEach((l) => l(t));
  return true;
}

/** The composer's side: called with each attached text. Returns the unsubscribe. */
export function onComposerAttach(l: (text: string) => void): () => void {
  listeners.add(l);
  changed();
  for (const t of waiting.splice(0)) l(t);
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

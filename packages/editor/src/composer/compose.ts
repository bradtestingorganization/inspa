/**
 * Putting words and an element into the composer from elsewhere (History's Follow up and Ask about this change, C11):
 * one channel per page, like the toasts, so a surface that has no composer store in hand can still hand it a prompt.
 * The composer opens with the text and the element chip, and takes focus; nothing is sent until the person sends it.
 */
import type { Mention } from "./mentions.js";
import type { PromptTarget } from "./Composer.js";
import type { Where } from "./store.js";

export interface ComposeRequest {
  text?: string;
  mentions?: readonly Mention[];
  target?: PromptTarget;
  where?: Where;
  /** The skill it is about (`listSkills`), as a chip. */
  skill?: string;
  /** In a new chat. */
  newChat?: true;
}

const subs = new Set<(r: ComposeRequest) => void>();
const openers = new Set<(r: ComposeRequest) => void>();

/** Hands the composer a prompt to finish. False (nothing done) while no composer is mounted. */
export function compose(r: ComposeRequest): boolean {
  for (const fn of openers) fn(r);
  for (const fn of subs) fn(r);
  return subs.size > 0;
}

/** The composer listens here. */
export function onCompose(fn: (r: ComposeRequest) => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

/**
 * Called before the composer hears of it: the chat panel puts the right chat, and its composer, on screen. A list of
 * chats has no composer, and opening another chat resets where its messages go, which would undo what is asked here.
 */
export function beforeCompose(fn: (r: ComposeRequest) => void): () => void {
  openers.add(fn);
  return () => {
    openers.delete(fn);
  };
}

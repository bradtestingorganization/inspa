/**
 * The composer for a reviewer in a shared session (master doc › E10 Composer, "No agent yet / reviewer"; E13 PP-7):
 * a reviewer can't prompt, so the composer reads "Comment on anything, or write @agent to propose a change". What
 * they write pins a comment to each selected element, and `@agent` in it also files a proposal an editor runs or
 * declines (Comments › Proposed runs). The proposal's own screen is PP-7's (slice 8); this only files it.
 */
import type { Frame } from "../doc.js";
import { asksAgent } from "../people/mentions.js";
import type { PromptTarget } from "./Composer.js";
import type { Mention } from "./mentions.js";

export const REVIEWER_PLACEHOLDER = "Comment on anything, or write @agent to propose a change";

/** What the control row says while a reviewer writes. */
export function reviewerHint(targets: readonly PromptTarget[], text: string, mentions: readonly Mention[] = []): string {
  const pinned = targets.filter((t) => t.element?.src);
  if (!pinned.length) return "Select something to comment on";
  const on = pinned.length === 1 ? pinned[0]!.name : `${pinned.length} elements`;
  return proposes(text, mentions) ? `Comments on ${on} and proposes a change to an editor` : `Comments on ${on}`;
}

/** The send button's word for a reviewer. */
export const reviewerSendLabel = (text: string, mentions: readonly Mention[] = []): string => (proposes(text, mentions) ? "Propose" : "Comment");

export interface ReviewerNote {
  src: string;
  text: string;
  component?: string;
  route?: string;
}

/** One comment per selected element (a comment pins to an element); a screen or nothing selected pins nothing. */
export function reviewerNotes(text: string, targets: readonly PromptTarget[], frames: readonly Frame[]): ReviewerNote[] {
  const t = text.trim();
  if (!t) return [];
  return targets.flatMap((target) => {
    const src = target.element?.src;
    if (!src) return [];
    const route = frames.find((f) => f.id === target.frameId)?.route ?? undefined;
    return [
      {
        src,
        text: t,
        ...(target.element?.isComponent ? { component: target.element.name } : {}),
        ...(route ? { route } : {}),
      },
    ];
  });
}

/** Whether a reviewer's comment also files a proposal for an editor: `@agent` typed, or an agent picked from the @ list. */
export const proposes = (text: string, mentions: readonly Mention[] = []): boolean => asksAgent(text) || mentions.some((m) => m.kind === "agent");

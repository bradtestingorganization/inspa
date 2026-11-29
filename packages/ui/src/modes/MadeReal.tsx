import type { ReactNode } from "react";
import { depthStore, type DepthStore } from "./depth.js";
import { useDepthFlags } from "./DepthSwitch.js";
import type { LeavingOutcome } from "./leaving.js";

export interface MadeRealProps {
  /** How the hand-off ended (the same outcome the sheet's done heading uses). */
  outcome: LeavingOutcome;
  /** Where a developer picks it up: the pull request (`pr`) or the host's "new pull request" page (`pushed`). */
  href?: string | null | undefined;
  /** Pro's done body (the PR link or manual steps, and the PR status card): as is in Pro, under Details in Simple. */
  children?: ReactNode;
  store?: DepthStore;
}

/** The plain sentence under Simple's done heading, and the label of its one link, per outcome. */
export const MADE_REAL_COPY: Readonly<Record<LeavingOutcome, { body: string; link?: string }>> = {
  pr: { body: "A developer has it now. They review your changes and build them into the app.", link: "See it" },
  pushed: { body: "One click left: open the review page and send it. A developer takes it from there.", link: "Open the review page" },
  kept: { body: "Your changes are saved here, but they couldn't be sent yet. Give a developer the details below, or try again later." },
};

/** Only a web address is a link. */
const webLink = (href: string | null | undefined): string | undefined => (href && /^https?:\/\//i.test(href) ? href : undefined);

/**
 * The end of Simple's Make it real (master doc, MODE-Drafts, "What each depth shows": Leaving). Once it is sent, Simple
 * says what happens next in one plain sentence, with one link where there is somewhere to go; the branch, the PR body,
 * the git commands and the PR card stay one click away under "Details for a developer". In Pro it renders its
 * `children` untouched, so the sheet's Hand off result is exactly today's.
 */
export function MadeReal({ outcome, href, children, store = depthStore }: MadeRealProps) {
  const { leaving } = useDepthFlags(store);
  if (leaving !== "make-it-real") return <>{children}</>;
  const copy = MADE_REAL_COPY[outcome];
  const link = copy.link ? webLink(href) : undefined;
  return (
    <div data-testid="made-real" data-outcome={outcome}>
      <p data-testid="made-real-body">{copy.body}</p>
      {link && (
        <div className="ip-compare-bar ip-sheet-foot">
          <a className="ip-handoff" href={link} target="_blank" rel="noreferrer" data-testid="made-real-link">
            {copy.link}
          </a>
        </div>
      )}
      {children != null && children !== false && (
        <details className="ip-manual-details" data-testid="made-real-details">
          <summary>Details for a developer</summary>
          {children}
        </details>
      )}
    </div>
  );
}

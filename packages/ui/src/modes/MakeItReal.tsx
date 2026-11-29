import { useState, type ReactNode } from "react";
import { depthStore, type DepthStore } from "./depth.js";
import { useDepthFlags } from "./DepthSwitch.js";

/** The button's tooltip: plain language, no branches, pull requests or file paths. */
export const MAKE_IT_REAL_TITLE = "Review these changes, then send them to a developer";

export interface MakeItRealProps {
  /** How many changes it will send (the same count Hand off shows). */
  changeCount?: number | undefined;
  /** Opens the hand-off flow, the same callback Hand off uses. */
  onHandoff?: (() => void) | undefined;
  /** Nothing to send yet. */
  disabled?: boolean | undefined;
  /** A link to this session in Inspa Cloud, when Cloud is connected. Omitted = no "Ask a teammate". */
  askLink?: string | undefined;
  /** Pro's way out (today's Hand off button), rendered instead when the depth leaves by hand-off. */
  children?: ReactNode;
  /** Test id of the primary button. */
  testId?: string | undefined;
  store?: DepthStore;
}

/**
 * The classic shell's way out of a draft-depth session. It opens the hand-off sheet, which sends the changes to a
 * developer, so its label is "Send to dev" (#722; master doc › Decisions › Words: "Make it real" means only linking a
 * draft to a repo, FR-19, and the Hand off button says "Send to dev"). The component and its test ids keep their names
 * until the editor lane removes the classic switch (#312).
 *
 * Simple's way out (master doc, "What each depth shows": Leaving): the button opens the same hand-off flow as
 * Pro's Hand off, and "Ask a teammate" copies a link to this session when Cloud is connected. In Pro it renders its
 * `children` (Hand off) untouched, so the top bar swaps one for the other at once when the depth changes.
 */
export function MakeItReal({ changeCount, onHandoff, disabled, askLink, children, testId = "make-it-real", store = depthStore }: MakeItRealProps) {
  const { leaving } = useDepthFlags(store);
  const [copied, setCopied] = useState(false);
  if (leaving !== "make-it-real") return <>{children}</>;
  const ask = () => {
    if (!askLink) return;
    void navigator.clipboard?.writeText(askLink)?.catch(() => {});
    setCopied(true);
  };
  const primary = (
    <button type="button" className="ip-handoff" data-testid={testId} disabled={!!disabled || !onHandoff} title={MAKE_IT_REAL_TITLE} onClick={onHandoff}>
      Send to dev
      {changeCount ? (
        <span className="ip-handoff-count" aria-label={`${changeCount} ${changeCount === 1 ? "change" : "changes"}`}>
          {changeCount}
        </span>
      ) : null}
    </button>
  );
  // No Cloud link: no "Ask a teammate" at all (no dead control), and the bar's layout is exactly Hand off's.
  if (!askLink) return primary;
  return (
    <span className="ip-make-real" data-testid="make-it-real-group" style={{ display: "inline-flex", alignItems: "center", gap: "var(--ip-space-6)" }}>
      <button
        type="button"
        className="ip-hbtn ip-make-real-ask"
        data-testid="make-it-real-ask"
        title="Copy a link to this session for a teammate to pick up"
        onClick={ask}
      >
        {copied ? "Link copied" : "Ask a teammate"}
      </button>
      {primary}
    </span>
  );
}

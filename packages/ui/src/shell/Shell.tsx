import type { ReactNode } from "react";
import type { setupNotices } from "../api.js";

/** One setup notice above the workspace (sign-in, screenshot browser). */
export type ShellNotice = ReturnType<typeof setupNotices>[number];

export interface ShellProps {
  /** The bar along the top (`<TopBar>`). */
  topBar: ReactNode;
  /** Setup notices shown between the top bar and the panels; none = no strip. */
  notices: readonly ShellNotice[];
  /** The left side panel (`<LeftPanel>`). */
  left: ReactNode;
  /** The board and the canvas between the panels (`<CanvasArea>`). */
  center: ReactNode;
  /** The right side panel (`<RightPanel>`). */
  right: ReactNode;
  /** Sheets and dialogs over the whole workspace (palette, handoff, compare, ...). */
  children?: ReactNode;
}

/**
 * The editor frame (#895): top bar, notices, then left panel | canvas | right panel, with sheets on
 * top. It only lays the slots out; what goes in each lives in TopBar, LeftPanel, CanvasArea and
 * RightPanel (see https://inspa.app/docs/ui-architecture.html).
 */
export function Shell({ topBar, notices, left, center, right, children }: ShellProps) {
  return (
    <div className="ip-shell">
      {topBar}

      {notices.length > 0 && (
        <div className="ip-setup" data-testid="setup-notices">
          {notices.map((n) => (
            <p key={n.text} className={`ip-setup-${n.kind}`} role={n.kind === "warn" ? "alert" : "status"}>
              {n.text}
              {n.fix && <> {n.fix}</>}
            </p>
          ))}
        </div>
      )}

      <div className="ip-body">
        {left}
        {center}
        {right}
      </div>
      {/* E03: the zoom controls (Workspace portals them here) are the navigator island, bottom right. */}
      <div className="v-isl v-br ip-isl ip-navigator" role="group" aria-label="Navigator">
        <span id="ip-view-slot" className="ip-view-slot" />
      </div>
      {children}
    </div>
  );
}

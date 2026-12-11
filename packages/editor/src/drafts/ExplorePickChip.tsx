/**
 * Pick and Rejected on explore drafts (FR-19, P1-2; Decisions › Losing options): an option that lost a pick shows a
 * Rejected chip (with the reason as its tooltip) and stays; while options are still open, each has Pick, which keeps
 * the others as explore drafts marked Rejected. Nothing enters the working tree: that is Make it real's.
 * DX-9: a Rejected option has Bring back (a candidate again, one History step); one brought back has Pick it instead,
 * which re-runs the pick as one step. Each is one undo.
 */
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";

/** The Rejected chip's tooltip: why it lost, then what the check pass measured (Decisions › Losing options). */
export function rejectedTitle(pick: { why?: string; metrics?: readonly string[] }): string {
  const lost = pick.why ? `Lost the pick: ${pick.why}` : "Lost a pick; kept so you can make it real later";
  return pick.metrics?.length ? `${lost} · ${pick.metrics.join(", ")}` : lost;
}

export function ExplorePickChip({ frame }: { frame: Frame }) {
  const pick = useFrameFacts(frame.id)?.pick;
  const commands = useFrameCommands();
  if (!pick) return null;
  if (pick.rejected) {
    return (
      <>
        <span className="v-chip" data-testid="editor-frame-rejected" title={rejectedTitle(pick)}>
          Rejected
        </span>
        {commands.bringBack ? (
          <button
            type="button"
            className="v-chip"
            data-testid="editor-frame-bring-back"
            title="Make it a candidate again; its reasons stay in the decision"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => commands.bringBack?.(frame.id)}
          >
            Bring back
          </button>
        ) : null}
      </>
    );
  }
  return (
    <button
      type="button"
      className="v-chip"
      data-testid="editor-frame-pick-explore"
      data-instead={pick.instead ? "" : undefined}
      aria-disabled={commands.pickExplore ? undefined : true}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => commands.pickExplore?.(frame.id)}
    >
      {pick.instead ? "Pick it instead" : "Pick"}
    </button>
  );
}

export const EXPLORE_PICK_CHIP: FrameChip = { id: "explore-pick", order: 6, kind: "other", Chip: ExplorePickChip };

registerFrameChip(EXPLORE_PICK_CHIP);

/**
 * Pick and Rejected on explore drafts (FR-19, P1-2; Decisions › Losing options): an option that lost a pick shows a
 * Rejected chip (with the reason as its tooltip) and stays; while options are still open, each has Pick, which keeps
 * the others as explore drafts marked Rejected. Nothing enters the working tree: that is Make it real's.
 */
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";

export function ExplorePickChip({ frame }: { frame: Frame }) {
  const pick = useFrameFacts(frame.id)?.pick;
  const commands = useFrameCommands();
  if (!pick) return null;
  if (pick.rejected) {
    return (
      <span
        className="v-chip"
        data-testid="editor-frame-rejected"
        title={pick.why ? `Lost the pick: ${pick.why}` : "Lost a pick; kept so you can make it real later"}
      >
        Rejected
      </span>
    );
  }
  return (
    <button
      type="button"
      className="v-chip"
      data-testid="editor-frame-pick-explore"
      aria-disabled={commands.pickExplore ? undefined : true}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => commands.pickExplore?.(frame.id)}
    >
      Pick
    </button>
  );
}

export const EXPLORE_PICK_CHIP: FrameChip = { id: "explore-pick", order: 6, kind: "other", Chip: ExplorePickChip };

registerFrameChip(EXPLORE_PICK_CHIP);

/**
 * The Proposal chip: an agent's component proposal (Make component) shown as a sheet of its variants. It lives in
 * `inspa/drafts/` until Make it real (frame menu) promotes it into the repo, or Remove discards it.
 */
import type { Frame } from "../doc.js";
import { useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";

export function ProposalChip({ frame }: { frame: Frame }) {
  if (!useFrameFacts(frame.id)?.proposal) return null;
  return (
    <span className="v-chip v-chip--draft" data-testid="editor-frame-proposal" title="A component the agent proposed: not in your app until you make it real">
      Proposal
    </span>
  );
}

export const PROPOSAL_CHIP: FrameChip = { id: "proposal", order: 5, kind: "other", Chip: ProposalChip };

registerFrameChip(PROPOSAL_CHIP);

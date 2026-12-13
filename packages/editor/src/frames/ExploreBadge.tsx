/**
 * The Explore badge (FR-19; master doc › E15 Trust, PF-Explore editor row): a frame whose facts `kind` is `explore`
 * is an explore draft, kept outside the user's files until Make it real, and its header says so with the kit's
 * `.v-chip--explore` (#459: the word "Explore" in a dashed ring). It only labels the frame, so it is a <span>, as the
 * kit's contract asks; Make it real is the frame menu's (FR-11), not the badge's.
 *
 * It joins every frame's header through `registerFrameChip` when this module loads (the index exports it, so the
 * editor always has it) and draws nothing on a frame that is not an explore draft. Order 5 puts it right after the
 * name and route, before the state chip (10), like the Draft chip it stands in for. It is an "other" chip: under
 * 260 px of frame only the state chip stays.
 */
import type { Frame } from "../doc.js";
import { useFrameFacts, type FrameFacts } from "./facts.js";
import { registerFrameChip, type FrameChip } from "./FrameHeader.js";

export const EXPLORE_LABEL = "Explore";
/** The tooltip, in the master doc Terms words for an explore draft, with no code or git words (Decisions › "No git words"). */
export const EXPLORE_TITLE = "An explore draft: free to throw away, and not sent to dev until you make it real";

/** Whether a frame is an explore draft. A frame the host has said nothing about is not. */
export const isExplore = (facts: Pick<FrameFacts, "kind"> | null): boolean => facts?.kind === "explore";

export function ExploreBadge({ frame }: { frame: Frame }) {
  const facts = useFrameFacts(frame.id);
  if (!isExplore(facts)) return null;
  return (
    <span className="v-chip v-chip--explore" data-testid="editor-frame-explore" title={EXPLORE_TITLE}>
      {EXPLORE_LABEL}
      {facts?.exploreBadge ? (
        <span className="ed-explore-set" data-testid="editor-frame-explore-set">
          {` · ${facts.exploreBadge}`}
        </span>
      ) : null}
    </span>
  );
}

export const EXPLORE_CHIP: FrameChip = { id: "explore", order: 5, kind: "other", Chip: ExploreBadge };

registerFrameChip(EXPLORE_CHIP);

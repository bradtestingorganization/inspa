/**
 * The take chip (#838; master doc › MODE-Drafts, the three takes): a screen draft asked for ×3 shows its takes as
 * sibling frames, each with a chip "Take B" and, until one is picked, a Pick button. The picked take is marked
 * Picked and the others stay at rest and are kept: a pick never removes a take. A draft with one take has no chip.
 * Joins every header through `registerFrameChip` (order 6, right after the Explore/Draft chips).
 */
import type { Frame } from "../doc.js";
import { useFrameCommands, useFrameFacts } from "../frames/facts.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";

export function TakeChip({ frame }: { frame: Frame }) {
  const take = useFrameFacts(frame.id)?.take;
  const commands = useFrameCommands();
  if (!take) return null;
  if (take.picked) {
    return (
      <span className="v-chip v-chip--on" data-testid="editor-frame-take" data-picked="">
        Take {take.letter} · Picked
      </span>
    );
  }
  if (take.decided) {
    return (
      <span className="v-chip" data-testid="editor-frame-take">
        Take {take.letter}
      </span>
    );
  }
  return (
    <>
      <span className="v-chip" data-testid="editor-frame-take">
        Take {take.letter}
      </span>
      <button
        type="button"
        className="v-chip"
        data-testid="editor-frame-pick"
        aria-label={`Pick take ${take.letter}`}
        aria-disabled={commands.pickTake ? undefined : true}
        onClick={() => commands.pickTake?.(frame.id)}
      >
        Pick
      </button>
    </>
  );
}

export const TAKE_CHIP: FrameChip = { id: "take", order: 6, kind: "other", Chip: TakeChip };

registerFrameChip(TAKE_CHIP);

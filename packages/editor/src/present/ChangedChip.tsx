/**
 * The Changed chip (E04 header chips; classic CanvasChanged.tsx): a frame whose page the session changed says so in its
 * header, and when the daemon has the page's before shot, how to see it (hold B). It joins every header through
 * `registerFrameChip` when this module loads (Tools.tsx imports it), after the state chip's neighbours at order 8, and is
 * an "other" chip: under 260 px of frame only the state chip stays.
 */
import type { Frame } from "../doc.js";
import { registerFrameChip, type FrameChip } from "../frames/FrameHeader.js";
import { useBeforeShot, useChangedIds } from "./changed.js";

export function ChangedChip({ frame }: { frame: Frame }) {
  const changed = useChangedIds().has(frame.id);
  const before = useBeforeShot(frame);
  if (!changed) return null;
  return (
    <span
      className="v-chip ed-changed-chip"
      data-testid="editor-frame-changed"
      title={before ? "Changed in this session. Hold B over the screen to see it before." : "Changed in this session"}
      aria-label={`${frame.name} was changed in this session${before ? ". Hold B over it to see it before." : ""}`}
    >
      <span className="ed-changed-dot" aria-hidden="true" />
      Changed
    </span>
  );
}

export const CHANGED_CHIP: FrameChip = { id: "changed", order: 8, kind: "other", Chip: ChangedChip };

registerFrameChip(CHANGED_CHIP);

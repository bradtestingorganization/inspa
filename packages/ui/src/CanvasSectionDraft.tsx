import { useView } from "./stores/viewStore.js";

/**
 * The box the Section tool (Shift+S) is drawing on the canvas, in canvas px inside the camera's layer. It reads the
 * draft from the view store itself (#15), so drawing a section renders only this, never the canvas.
 */
export function CanvasSectionDraft() {
  const draft = useView((s) => s.sectionDraft);
  if (!draft) return null;
  return (
    <div
      className="ip-section-draft"
      data-testid="section-draft"
      style={{ left: Math.min(draft.x, draft.x + draft.w), top: Math.min(draft.y, draft.y + draft.h), width: Math.abs(draft.w), height: Math.abs(draft.h) }}
    />
  );
}

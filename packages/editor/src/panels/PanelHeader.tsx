/** A panel's 40 px header (master doc › E08 Panels, PN-2): the title, then a mono count, then Close (`\`). */
import { CloseGlyph } from "./icons.js";

export function PanelHeader({ title, count, onClose }: { title: string; count?: number; onClose: () => void }) {
  return (
    <header className="v-ph">
      <b>{title}</b>
      {count !== undefined && (
        <span className="n" data-testid="editor-panel-count">
          {count}
        </span>
      )}
      <button type="button" className="v-ib" aria-label={`Close ${title}`} title="Close (\)" onClick={onClose} data-testid="editor-panel-close">
        <CloseGlyph />
      </button>
    </header>
  );
}

/** The window the canvas fills, for the camera's fits. */
export function canvasSize(el: Element | null): { w: number; h: number } {
  const ed = el?.closest<HTMLElement>(".ed");
  return { w: ed?.clientWidth || window.innerWidth, h: ed?.clientHeight || window.innerHeight };
}

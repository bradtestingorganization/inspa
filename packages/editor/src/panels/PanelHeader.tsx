/** A panel's 40 px header (master doc › E08 Panels, PN-2): the title, then a mono count, then Close (`\`). */
import { tip } from "../surfaces/tips.js";
import { CloseGlyph } from "./icons.js";

export function PanelHeader({ title, count, scope, onClose }: { title: string; count?: number; scope?: string; onClose: () => void }) {
  return (
    <header className="v-ph">
      {/* V3-06 › Panel: the title is the panel's heading. */}
      <h2 className="ed-ph-t">
        <b>{title}</b>
      </h2>
      {scope !== undefined && (
        <span className="n" data-testid="editor-panel-scope">
          {scope}
        </span>
      )}
      {count !== undefined && (
        <span className="n" data-testid="editor-panel-count">
          {count}
        </span>
      )}
      <button type="button" className="v-ib" aria-label={`Close ${title}`} {...tip("Close", "\\")} onClick={onClose} data-testid="editor-panel-close">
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

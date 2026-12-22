/** A left panel's 44 px header: the title, then a mono count. */
export function PanelHeader({ title, count, scope }: { title: string; count?: number; scope?: string }) {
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
    </header>
  );
}

/** The window the canvas fills, for the camera's fits. */
export function canvasSize(el: Element | null): { w: number; h: number } {
  const ed = el?.closest<HTMLElement>(".ed");
  return { w: ed?.clientWidth || window.innerWidth, h: ed?.clientHeight || window.innerHeight };
}

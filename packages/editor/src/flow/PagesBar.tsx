/** "Add N more": pages the app has that the canvas does not show. */
import { useCommands, useDoc } from "../stores.js";

export function PagesBar() {
  const missing = useDoc((s) => s.pages.missing);
  const { addPages } = useCommands();
  if (!addPages || !missing.length) return null;
  return (
    <div className="ed-pop ed-pages-bar" role="region" aria-label="Pages" data-testid="editor-pages-bar">
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-add-pages" onClick={() => addPages(missing)}>
        Add {missing.length} more
      </button>
    </div>
  );
}

/** "Add N more": pages the app has that the canvas does not show. */
import { useCommands, useDoc, useView } from "../stores.js";
import { inLibrary } from "../system/libraryView.js";

export function PagesBar() {
  const missing = useDoc((s) => s.pages.missing);
  const { addPages } = useCommands();
  const library = useView(inLibrary);
  if (library || !addPages || !missing.length) return null;
  return (
    <div className="ed-pop ed-pages-bar" role="region" aria-label="Pages" data-testid="editor-pages-bar">
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-add-pages" onClick={() => addPages(missing)}>
        Add {missing.length} more
      </button>
    </div>
  );
}

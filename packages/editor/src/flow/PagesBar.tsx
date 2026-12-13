/** "Add N more" (pages the app has that the canvas does not show) and routes that need an example URL (first run). */
import { useState } from "react";
import { useCommands, useDoc } from "../stores.js";

export function PagesBar() {
  const pages = useDoc((s) => s.pages);
  const { addPages } = useCommands();
  const [path, setPath] = useState("");
  if (!addPages || (!pages.missing.length && !pages.needExample.length)) return null;
  const example = pages.needExample[0];
  return (
    <div className="ed-pop ed-pages-bar" role="region" aria-label="Pages" data-testid="editor-pages-bar">
      {pages.missing.length > 0 && (
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-add-pages" onClick={() => addPages(pages.missing)}>
          Add {pages.missing.length} more
        </button>
      )}
      {example && (
        <form
          className="ed-pages-ex"
          onSubmit={(e) => {
            e.preventDefault();
            if (path.startsWith("/")) addPages([path]);
            setPath("");
          }}
        >
          <label>
            <code title={example}>{example}</code> needs an example
            <input className="ip-kit-input" value={path} placeholder={example.replace(/:\w+|\*/g, "1")} onChange={(e) => setPath(e.target.value)} />
          </label>
        </form>
      )}
    </div>
  );
}

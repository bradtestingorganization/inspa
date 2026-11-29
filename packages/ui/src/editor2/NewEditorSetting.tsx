/**
 * Settings › New editor (#312): the switch for the new editor (@inspa/editor), kept in this browser (./flag.ts). It
 * opens at once: the page loads again in the editor picked. `INSPA_EDITOR=2` turns it on for everyone on a machine.
 */
import { useState } from "react";
import { readNewEditorSetting, withoutEditorParam, writeNewEditorSetting } from "./flag.js";

export function NewEditorSetting({ go = (url: string) => window.location.assign(url) }: { go?: (url: string) => void }) {
  const [on, setOn] = useState(() => readNewEditorSetting() === "new");
  return (
    <fieldset className="ip-sheet-steps" data-testid="settings-editor">
      <legend>Editor</legend>
      <label className="ip-sheet-step">
        <input
          type="checkbox"
          checked={on}
          data-testid="settings-new-editor"
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            writeNewEditorSetting(next);
            go(withoutEditorParam(window.location.href));
          }}
        />
        <span>
          New editor
          <span className="ip-sheet-step-n"> · preview: the canvas is the whole window. Opens now; the inspa menu has the way back.</span>
        </span>
      </label>
    </fieldset>
  );
}

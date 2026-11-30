/**
 * The keyboard shortcuts sheet (E12 sheets, E14 SY-1): "?" opens it on its own, the list grouped as the board shows.
 * Windows and Linux: ⌘ is Ctrl, ⌥ is Alt.
 */
import { SHORTCUT_GROUPS } from "../keys.js";
import { Sheet } from "./Sheet.js";

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const show = (k: string) => (mac ? k : k.replace("⌘", "Ctrl+").replace("⌥", "Alt+").replace("⇧", "Shift+"));

export function ShortcutList() {
  return (
    <div className="ed-keys" data-testid="editor-shortcuts">
      {SHORTCUT_GROUPS.map((g) => (
        <section key={g.title} className="ed-set-sec" aria-label={g.title}>
          <h3 className="ed-set-h">{g.title}</h3>
          <dl className="ed-set-keys">
            {g.rows.map((r) => (
              <div key={r.label} className="ed-set-row">
                <dt className="ed-set-n">{r.label}</dt>
                <dd>
                  {r.keys.map((k, i) =>
                    k === "to" ? (
                      <span key={i} className="ed-quiet">
                        {" "}
                        to{" "}
                      </span>
                    ) : (
                      <kbd key={i} className="ed-kbd">
                        {show(k)}
                      </kbd>
                    ),
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

export function ShortcutsSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  return (
    <Sheet size="md" title="Keyboard shortcuts" onClose={onClose} closing={closing} testId="editor-shortcuts-sheet">
      <ShortcutList />
    </Sheet>
  );
}

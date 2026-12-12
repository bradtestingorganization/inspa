/**
 * The stack note (#1617, master doc › PM-Specs-ON: ON-2): what the support matrix says about the app's stack, shown
 * once per project, between the set-up steps and the editor. The open answer carries it (#1532); the sentence is shown
 * word for word. For React 19.0 without a build plugin it also carries the fix, and the change `inspa init` would make,
 * which sits behind "Show the change" (no git words: Terms, "Words the app doesn't use").
 *
 * "Once" is per project and per sentence: the launcher remembers the last sentence it showed for a folder
 * ({@link noteSeen}, {@link rememberNote}), so the next open goes straight to the editor until what the matrix says changes.
 */
import { useId } from "react";
import "./stack-note.css";
import type { OpenNote } from "./api.js";

const KEY = "inspa.launcher.note:";

/** True when this exact sentence was already shown for the folder. Storage that can't be read counts as not shown. */
export function noteSeen(path: string, note: OpenNote, storage: Pick<Storage, "getItem"> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(KEY + path) === note.text;
  } catch {
    return false;
  }
}

/** Remember that the sentence was shown for the folder. */
export function rememberNote(path: string, note: OpenNote, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(KEY + path, note.text);
  } catch {
    // Not remembered: it is shown again next time, which is the safe side.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** `text` with `code` spans for its backticked parts (the fix names `inspa init` that way). */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}
    </>
  );
}

export function StackNote({ note, onContinue }: { note: OpenNote; onContinue: () => void }) {
  const changeId = useId();
  return (
    <div className="ipl-note" data-testid="stack-note">
      <p className="ipl-note-text" data-testid="stack-note-text">
        {note.text}
      </p>
      {note.fix && !note.init ? (
        <p className="ipl-note-fix" data-testid="stack-note-fix">
          <Words text={note.fix} />
        </p>
      ) : null}
      {note.init ? (
        <details className="ipl-note-change" data-testid="stack-note-change">
          <summary className="ipl-note-summary">Show the change</summary>
          {note.fix ? (
            <p className="ipl-note-fix" data-testid="stack-note-fix">
              <Words text={note.fix} />
            </p>
          ) : null}
          <pre className="ipl-note-init" id={changeId} tabIndex={0} aria-label="The change inspa init makes" data-testid="stack-note-init">
            {note.init.trimEnd()}
          </pre>
        </details>
      ) : null}
      <div className="ipl-note-actions">
        <button type="button" className="ip-submit" onClick={onContinue} data-testid="stack-note-continue">
          Open the project
        </button>
      </div>
    </div>
  );
}

/**
 * Designer notes (#299): the Notes section of the History tab. Notes are pinned to elements
 * with the Note tool (toolbar button or `N`): pick an element, type, **Add note**. Each shows
 * as a numbered marker on the canvas and is listed here to edit, delete or jump to. A note
 * whose element is gone after a reload is "detached": it keeps its last file:line, has no
 * marker, and still goes in the handoff PR's "Designer notes".
 */
import { useEffect, useRef, useState } from "react";
import type { DesignerNoteInfo } from "./api.js";
import { pathPart } from "./pages.js";

/** The element the Note tool picked, waiting for the note's text. */
export interface NoteDraft {
  src: string;
  component?: string;
}

export interface NotesSectionProps {
  notes: DesignerNoteInfo[];
  /** The Note tool is on (waiting for a click, or for the draft's text). */
  tool: boolean;
  draft: NoteDraft | null;
  /** A save is running: buttons are disabled. */
  busy: boolean;
  error: string | null;
  /** Resolves true when the note was saved. */
  onAdd: (text: string) => Promise<boolean>;
  onCancel: () => void;
  onUpdate: (id: string, text: string) => Promise<boolean>;
  onDelete: (id: string) => void;
  /** Select the note's element on the canvas (opening its page first when needed). */
  onJump?: (note: DesignerNoteInfo) => void;
  /** Review (Ink v8): resolve or reopen a note. Omitted = no button. */
  onResolve?: (id: string, resolved: boolean) => void;
  /** Review (Ink v8): select the note's element and put its text in the composer. Omitted = no button. */
  onTask?: (note: DesignerNoteInfo) => void;
  /** The page on the canvas, to tell notes made on another page. */
  currentRoute?: string | null;
}

/** `Component · file:line` for a note's element. */
export function noteChip(note: Pick<DesignerNoteInfo, "src" | "component">): string {
  const where = note.src.replace(/:(\d+):\d+$/, ":$1");
  return note.component ? `${note.component} · ${where}` : where;
}

/** The notes to draw as markers on `route`: attached, and made on that page (or on no known page). */
export function markerNotes(notes: DesignerNoteInfo[], route: string | null | undefined): DesignerNoteInfo[] {
  if (!route) return [];
  return notes.filter((x) => !x.detached && (!x.route || pathPart(x.route) === pathPart(route)));
}

function NoteText({
  label,
  initial,
  submit,
  busy,
  onSubmit,
  onCancel,
  testId,
}: {
  label: string;
  initial: string;
  submit: string;
  busy: boolean;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  testId: string;
}) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <form
      className="ip-dnote-form"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSubmit(text.trim());
      }}
    >
      <textarea
        ref={ref}
        aria-label={label}
        value={text}
        rows={3}
        maxLength={2000}
        placeholder="Why it looks this way, what to keep, what to check…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (text.trim()) onSubmit(text.trim());
          }
        }}
      />
      <span className="ip-dnote-actions">
        <button type="submit" className="ip-submit ip-dnote-save" disabled={busy || !text.trim()}>
          {submit}
        </button>
        <button type="button" className="ip-history-drop" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}

export function NotesSection({ notes, tool, draft, busy, error, onAdd, onCancel, onUpdate, onDelete, onJump, onResolve, onTask, currentRoute }: NotesSectionProps) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="ip-notes" aria-label="Designer notes" data-testid="notes-section">
      <h3 className="ip-notes-head">
        Notes{notes.length > 0 && <span className="ip-muted"> {notes.length}</span>}
      </h3>
      {error && (
        <p className="ip-history-note ip-history-note--error" role="alert" data-testid="notes-error">
          {error}
        </p>
      )}
      {tool && !draft && (
        <p className="ip-notes-hint" role="note" data-testid="notes-hint">
          Click an element on the canvas to pin a note to it. <button type="button" className="ip-link-btn" onClick={onCancel}>Cancel</button>
        </p>
      )}
      {draft && (
        <div className="ip-dnote-draft">
          <p className="ip-notes-hint">
            Note on <code>{noteChip(draft)}</code>
          </p>
          <NoteText
            key={draft.src}
            label="Note text"
            initial=""
            submit="Add note"
            busy={busy}
            testId="note-draft"
            onSubmit={(t) => void onAdd(t)}
            onCancel={onCancel}
          />
        </div>
      )}
      {notes.length === 0 && !draft && !tool && (
        <p className="ip-notes-hint">
          No notes yet. Use <strong>Note</strong> (N) to pin one to an element: the engineer reads them in the handoff PR.
        </p>
      )}
      {notes.length > 0 && (
        <ol className="ip-history-list" aria-label="Notes">
          {notes.map((note) => {
            const elsewhere = !!note.route && !!currentRoute && pathPart(note.route) !== pathPart(currentRoute);
            return (
              <li key={note.id} className="ip-history-step ip-dnote" data-detached={note.detached || undefined} data-resolved={note.resolved || undefined} data-testid={`note-${note.n}`}>
                <span className="ip-dnote-marker" aria-hidden="true">
                  {note.n}
                </span>
                <div className="ip-dnote-body">
                  {editing === note.id ? (
                    <NoteText
                      label={`Edit note ${note.n}`}
                      initial={note.text}
                      submit="Save"
                      busy={busy}
                      testId={`note-edit-${note.n}`}
                      onSubmit={(t) => void onUpdate(note.id, t).then((ok) => ok && setEditing(null))}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    <p className="ip-dnote-text">{note.text}</p>
                  )}
                  <span className="ip-history-meta">
                    <code className="ip-history-chip">{noteChip(note)}</code>
                    {note.route && <code className="ip-history-chip">{note.route}</code>}
                    {note.detached && (
                      <span
                        className="ip-dnote-detached"
                        data-testid={`note-detached-${note.n}`}
                        title="This element isn't on the page any more; the note keeps its last file:line and still goes in the PR"
                      >
                        detached
                      </span>
                    )}
                  </span>
                  {editing !== note.id && (
                    <span className="ip-dnote-actions">
                      {onTask && !note.resolved && (
                        <button type="button" className="ip-history-drop" disabled={busy || note.detached} aria-label={`Make note ${note.n} a task`} title="Select its element and put the note in the composer" onClick={() => onTask(note)}>
                          Make it a task
                        </button>
                      )}
                      {onResolve && (
                        <button type="button" className="ip-history-drop" disabled={busy} aria-label={`${note.resolved ? "Reopen" : "Resolve"} note ${note.n}`} onClick={() => onResolve(note.id, !note.resolved)}>
                          {note.resolved ? "Reopen" : "Resolve"}
                        </button>
                      )}
                      {onJump && (
                        <button
                          type="button"
                          className="ip-history-drop"
                          disabled={note.detached && !elsewhere}
                          aria-label={`Jump to the element of note ${note.n}`}
                          title={elsewhere ? `Open ${note.route} and select the element` : "Select the element on the canvas"}
                          onClick={() => onJump(note)}
                        >
                          {elsewhere ? "Open page" : "Jump"}
                        </button>
                      )}
                      <button type="button" className="ip-history-drop" disabled={busy} aria-label={`Edit note ${note.n}`} onClick={() => setEditing(note.id)}>
                        Edit
                      </button>
                      <button type="button" className="ip-history-drop" disabled={busy} aria-label={`Delete note ${note.n}`} onClick={() => onDelete(note.id)}>
                        Delete
                      </button>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** The right panel's Comments tab: every note on the canvas, open or resolved. A click opens its thread at the pin. */
import { useState } from "react";
import { useDoc, useViewApi } from "../stores.js";
import type { PinNote } from "../panels/commands.js";
import { Marked } from "./CommentPins.js";
import { age } from "./mentions.js";
import { frameOfNote } from "./place.js";
import { useThreads } from "./threads.js";
import { useYou } from "./useRole.js";

export function CommentsTab() {
  const view = useViewApi();
  const you = useYou();
  const frames = useDoc((s) => s.frames);
  const { notes, status, message, open, openThread } = useThreads();
  const [resolved, setResolved] = useState(false);
  const count = (r: boolean) => notes.filter((n) => !!n.resolved === r).length;
  const shown = notes.filter((n) => !!n.resolved === resolved);
  const where = (n: PinNote) => [frameOfNote(frames, n)?.name, n.component].filter(Boolean).join(", ");
  return (
    <div className="ed-insp-body ed-cmts" data-testid="comments-tab">
      <div className="ed-cmts-f" role="group" aria-label="Show">
        {[false, true].map((r) => (
          <button
            key={String(r)}
            type="button"
            className="ed-cmts-p"
            aria-pressed={resolved === r}
            data-testid={`comments-${r ? "resolved" : "open"}`}
            onClick={() => setResolved(r)}
          >
            {r ? "Resolved" : "Open"} <span className="n">{count(r)}</span>
          </button>
        ))}
      </div>
      {status === "error" ? (
        <p className="ed-insp-note" role="alert">
          Comments didn't load. {message}
        </p>
      ) : shown.length === 0 ? (
        <p className="ed-insp-note" data-testid="comments-empty">
          {resolved ? "Nothing resolved yet." : "No open comments. Pick Comment, then click anything on a page."}
        </p>
      ) : (
        shown.map((n) => (
          <button
            key={n.id}
            type="button"
            className="ed-cmts-r"
            aria-pressed={open === n.id}
            data-testid="comments-row"
            onClick={() => {
              const frame = frameOfNote(frames, n);
              if (frame) view.getState().select(frame.id);
              view.getState().setShowComments(true);
              openThread(n.id);
            }}
          >
            <span className="ed-cmts-n" aria-hidden="true">
              {n.n}
            </span>
            <span className="ed-cmts-b">
              <b>{!n.author || n.author === you ? "You" : n.author}</b>
              {n.at && <span className="m"> {age(n.at)}</span>}
              <span className="t">
                <Marked text={n.text} />
              </span>
              <span className="m">{where(n)}</span>
            </span>
          </button>
        ))
      )}
    </div>
  );
}

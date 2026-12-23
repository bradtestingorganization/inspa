/** The right panel's Comments tab: every note on the canvas, open or resolved, and the ones to send to the chat. */
import { useState } from "react";
import { attachToComposer } from "../composer/attach.js";
import { initials } from "../session.js";
import { useDoc, useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import type { PinNote } from "../panels/commands.js";
import { peopleApi } from "./api.js";
import { colorOfName, Marked } from "./CommentPins.js";
import { age } from "./mentions.js";
import { frameOfNote, onCanvas } from "./place.js";
import { can } from "./roles.js";
import { useThreads } from "./threads.js";
import { useRole, useYou } from "./useRole.js";

/** The comments as the chat reads them: what each is on, where that is in the code, and what was said. */
export function commentsPrompt(notes: readonly PinNote[], where: (n: PinNote) => string): string {
  const at = (n: PinNote) => (onCanvas(n) ? n.route : n.src);
  const one = (n: PinNote) => [`${where(n)}${at(n) ? ` (${at(n)})` : ""}: ${n.text}`, ...(n.replies ?? []).map((r) => `${r.author}: ${r.text}`)].join("\n   ");
  return notes.length === 1 ? `Comment on ${one(notes[0]!)}` : ["Comments:", ...notes.map((n, i) => `${i + 1}. ${one(n)}`)].join("\n");
}

export function CommentsTab() {
  const view = useViewApi();
  const you = useYou();
  const role = useRole();
  const frames = useDoc((s) => s.frames);
  const { notes, status, message, open, openThread } = useThreads();
  const [resolved, setResolved] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = (r: boolean) => notes.filter((n) => !!n.resolved === r).length;
  const canSend = can(role, "prompt");
  const waiting = canSend && !resolved ? notes.filter((n) => !n.resolved && !n.sent) : [];
  const shown = notes.filter((n) => !!n.resolved === resolved && !waiting.includes(n));
  const where = (n: PinNote) => [...new Set([frameOfNote(frames, n)?.name, n.component])].filter(Boolean).join(", ");
  const name = (author?: string) => (!author || author === you ? "You" : author);
  const show = (n: PinNote) => {
    const frame = frameOfNote(frames, n);
    if (frame) view.getState().select(frame.id);
    view.getState().setShowComments(true);
    openThread(n.id);
  };
  const send = async () => {
    if (!attachToComposer(commentsPrompt(waiting, where))) return void toast("The chat isn't open here");
    setBusy(true);
    try {
      for (const n of waiting) useThreads.getState().set(await peopleApi.sent(n.id));
    } catch (e) {
      toast(e instanceof Error ? e.message : "The comments are in the chat, but still listed as not sent");
    } finally {
      setBusy(false);
    }
  };
  const rows = (n: PinNote) => [
    <button key={n.id} type="button" className="ed-cmts-r" aria-pressed={open === n.id} data-testid="comments-row" onClick={() => show(n)}>
      <span className="ed-cmts-n" aria-hidden="true">
        {n.n}
      </span>
      <span className="ed-cmts-b">
        <b>{name(n.author)}</b>
        {n.at && <span className="m"> {age(n.at)}</span>}
        <span className="t">
          <Marked text={n.text} />
        </span>
        <span className="m">{where(n)}</span>
      </span>
    </button>,
    ...(n.replies ?? []).map((r) => (
      <button key={r.id} type="button" className="ed-cmts-r" data-testid="comments-reply" onClick={() => show(n)}>
        <span className="v-av" data-person={colorOfName(r.author)} aria-hidden="true">
          {initials(r.author) || "?"}
        </span>
        <span className="ed-cmts-b">
          <b>{name(r.author)}</b>
          {r.at && <span className="m"> {age(r.at)}</span>}
          <span className="t">
            <Marked text={r.text} />
          </span>
          <span className="m">Reply to {n.n}</span>
        </span>
      </button>
    )),
  ];
  return (
    <div className="ed-cmts" data-testid="comments-tab">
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
      ) : shown.length === 0 && waiting.length === 0 ? (
        <p className="ed-insp-note" data-testid="comments-empty">
          {resolved ? "Nothing resolved yet." : "No open comments. Pick Comment, then click anything on a page."}
        </p>
      ) : (
        shown.flatMap(rows)
      )}
      {waiting.length > 0 && (
        <div className="ed-cmts-u" role="group" aria-label="Not sent yet">
          <div className="h">Not sent yet</div>
          <div className="l">{waiting.flatMap(rows)}</div>
          <div className="s">
            <button type="button" disabled={busy} data-testid="comments-send" onClick={() => void send()}>
              Send {waiting.length === 1 ? "1 comment" : `${waiting.length} comments`} to chat
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

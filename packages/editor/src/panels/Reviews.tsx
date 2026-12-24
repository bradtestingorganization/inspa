/**
 * The comments on the open design's pull request, in Chat: a line above the messages that says how many are open, and
 * the list it opens, each with what was written, where, and Ask to fix.
 */
import type { ReviewComment } from "@inspa/protocol";
import { useState } from "react";
import { useStore } from "zustand";
import { useFlyTo, type RunsHost } from "../runs/cards.js";
import { agoText } from "../runs/chats.js";
import { useCommands, useDoc } from "../stores.js";
import { Said } from "./ChatMessages.js";
import { keyOf, putAway, savePutAway, standingOf, useReviews, type Standing } from "./review-store.js";
import "./reviews.css";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "3 comments on pull request 12": opens the list. */
export function ReviewsLine({ onOpen }: { onOpen: () => void }) {
  const pr = useReviews((s) => s.pr);
  const comments = useReviews((s) => s.comments);
  const error = useReviews((s) => s.error);
  if (!pr || (!comments.length && !error)) return null;
  const away = putAway();
  const open = comments.filter((c) => c.fix !== "sent" && !away.has(keyOf(c))).length;
  const on = `on pull request ${pr.number}`;
  return (
    <button type="button" className="ed-reviews-line" data-testid="reviews-open" data-open={open || undefined} onClick={onOpen}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.500 3.500h11v7.500H8L5 13.500V11H2.500z" />
      </svg>
      <span>{open ? `${count(open, "comment")} ${on}` : comments.length ? `No open comments ${on}` : `Comments ${on}`}</span>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 3.500L10.500 8 6 12.500" />
      </svg>
    </button>
  );
}

const LINES: Record<Exclude<Standing, "open">, string> = {
  waiting: "Waiting for its turn",
  working: "Being fixed",
  needs: "Needs your answer in the chat",
  failed: "That didn't work",
  unchanged: "Nothing was changed. The chat says why",
  changed: "Fixed in this design, not sent yet",
  sent: "Fixed and sent",
};

export function ReviewsList({ runs, onBack }: { runs: RunsHost; onBack: () => void }) {
  const { pr, comments, others, error, sending, failed } = useReviews((s) => s);
  const all = useStore(runs.store, (s) => s.runs);
  const { reviews: cmd } = useCommands();
  const [away, setAway] = useState(putAway);
  const put = (c: ReviewComment, on: boolean) => {
    const next = new Set(away);
    if (on) next.add(keyOf(c));
    else next.delete(keyOf(c));
    savePutAway(next);
    setAway(next);
  };
  const shown = comments.filter((c) => !away.has(keyOf(c)));
  const rest = comments.filter((c) => away.has(keyOf(c)));
  const unsent = comments.filter((c) => c.fix === "changed");
  const going = unsent.length > 0 && comments.some((c) => ["waiting", "working"].includes(standingOf(c, all).is));
  const row = (c: ReviewComment) => (
    <Comment
      key={c.id}
      c={c}
      runs={runs}
      sending={sending}
      {...(cmd ? { onAsk: (about: string) => cmd.ask(c, about) } : {})}
      onShow={(chat) => {
        runs.chats?.open(chat);
        onBack();
      }}
      isAway={away.has(keyOf(c))}
      onAway={(on) => put(c, on)}
    />
  );
  return (
    <>
      <header className="v-ph ed-chat-ph">
        <button type="button" className="ed-chat-back" data-testid="reviews-back" autoFocus onClick={onBack}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.5 3.500L5 8l4.500 4.500" />
          </svg>
          Chat
        </button>
        <h2 className="ed-ph-t">
          <b>{pr ? `Pull request ${pr.number}` : "Comments"}</b>
        </h2>
        {pr && (
          <a className="ed-reviews-link" href={pr.url} target="_blank" rel="noreferrer">
            GitHub
          </a>
        )}
      </header>
      <div className="ed-chat ed-reviews" data-testid="reviews">
        {error && <p className="ed-muted">{error}</p>}
        {!comments.length && !error && <p className="ed-muted">{pr ? "Nobody has written a comment yet." : "This design has no open pull request."}</p>}
        {(unsent.length > 0 || sending || failed) && pr && (
          <section className="ed-reviews-send" data-testid="reviews-send" role="status">
            {sending ? (
              <p>Sending to pull request {pr.number}…</p>
            ) : (
              <>
                <p>
                  {failed ??
                    (unsent.length
                      ? `${count(unsent.length, "fix").replace("fixs", "fixes")} not in the pull request yet.`
                      : "The pull request wasn't updated.")}
                  {others > 0 && ` ${others === 1 ? "1 other change" : `${others} other changes`} of yours would go too.`}
                </p>
                {cmd && !going && (
                  <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => void cmd.send()}>
                    Send to pull request {pr.number}
                  </button>
                )}
              </>
            )}
          </section>
        )}
        {shown.map(row)}
        {rest.length > 0 && (
          <details className="ed-did">
            <summary>{rest.length} put away</summary>
            <div className="ed-reviews-rest">{rest.map(row)}</div>
          </details>
        )}
      </div>
    </>
  );
}

function Comment({
  c,
  runs,
  sending,
  onAsk,
  onShow,
  isAway,
  onAway,
}: {
  c: ReviewComment;
  runs: RunsHost;
  sending: boolean;
  onAsk?: (about: string) => void;
  onShow: (chat: string) => void;
  isAway: boolean;
  onAway: (on: boolean) => void;
}) {
  const all = useStore(runs.store, (s) => s.runs);
  const frame = useDoc((s) => (c.page ? s.frames.find((f) => f.route === c.page && !f.stateOf) : undefined));
  const fly = useFlyTo();
  const { is, run } = standingOf(c, all);
  const file = c.file?.split("/").at(-1);
  const about = frame?.name ?? file;
  const can = is === "open" || is === "failed" || is === "unchanged";
  return (
    <article className="ed-review" data-testid="review" data-standing={is}>
      <header>
        {frame ? (
          <button type="button" className="ed-review-at" onClick={() => fly(frame.id)}>
            {frame.name}
          </button>
        ) : null}
        {file && (
          <span className="ed-review-file" title={c.file}>
            {file}
            {c.line ? `, line ${c.line}` : ""}
          </span>
        )}
        <time dateTime={c.at}>{agoText(c.at)}</time>
      </header>
      {c.said.map((s, i) => (
        <div key={i} className="ed-review-said">
          <b>{s.author}</b>
          <ReviewText text={s.text} />
        </div>
      ))}
      {!c.team && can && <p className="ed-muted">Written by someone outside the project's team, so you look at the fix before it is sent.</p>}
      <footer>
        {is !== "open" && (
          <span className="ed-review-is" role="status">
            {is === "changed" && sending ? "Fixed, being sent" : LINES[is]}
          </span>
        )}
        {can && onAsk && (
          <button type="button" className="v-act" data-testid="review-fix" onClick={() => onAsk(about ?? "the pull request")}>
            {is === "open" ? "Ask to fix" : "Ask again"}
          </button>
        )}
        {run?.chat && is !== "waiting" && (
          <button type="button" className="ed-review-quiet" onClick={() => onShow(run.chat!)}>
            Show in chat
          </button>
        )}
        {c.url && (
          <a className="ed-review-quiet" href={c.url} target="_blank" rel="noreferrer">
            Open on GitHub
          </a>
        )}
        {(can || is === "sent") && (
          <button type="button" className="ed-review-quiet" onClick={() => onAway(!isAway)}>
            {isAway ? "Bring back" : "Put away"}
          </button>
        )}
      </footer>
    </article>
  );
}

/** A comment's words, with its code apart. */
export function ReviewText({ text }: { text: string }) {
  const parts = text.split(/^```([^\n]*)\n([\s\S]*?)(?:^```[^\S\n]*$|$(?![\s\S]))/m);
  return (
    <>
      {parts.map((p, i) => {
        if (i % 3 === 1) return null;
        if (i % 3 === 0)
          return p.trim() ? (
            <p key={i}>
              <Said text={p.trim()} />
            </p>
          ) : null;
        return (
          <figure key={i}>
            {parts[i - 1]!.trim() === "suggestion" && <figcaption>Suggested code</figcaption>}
            <pre>{p.replace(/\n$/, "")}</pre>
          </figure>
        );
      })}
    </>
  );
}

/** The messages of the open chat: what you said, what the agent did and answered, what changed, and what it asks. */
import { startsDesign } from "../designs/model.js";
import { useContext, useState, useSyncExternalStore } from "react";
import { ApprovalCard, ClashCard, FailureCard, QuestionCard, useFlyTo, VersionsCard } from "../runs/cards.js";
import { aboutText, saidText, spoken, versionName, type ChatItem, type ChatMessage } from "../runs/chats.js";
import { partOf, stepLines, type StepLine } from "../runs/steps.js";
import { workOf } from "../runs/work.js";
import { WorkLine } from "../runs/WorkLine.js";
import { canResend, isLive, needsYou, optionsDecided, type Run, type RunsCommands } from "../runs/store.js";
import { AddedCard, PrototypeCard } from "../drafts/PrototypeCard.js";
import { matchRoute, needsExample } from "../flow/routes.js";
import { isUndone } from "../history/restore.js";
import { OverlayContext } from "../overlay/selection.js";
import { drawnIn } from "../scene/message.js";
import { keepPicture } from "../context/editorContext.js";
import { useCommands, useDoc, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

const EYE = "M1.800 8S4 3.800 8 3.800 14.200 8 14.200 8 12 12.200 8 12.200 1.800 8 1.800 8zM8 9.600a1.600 1.600 0 1 0 0-3.200 1.600 1.600 0 0 0 0 3.200z";
const PENCIL = "M2.5 13.5l2.5-.6 8-8L11.1 3l-8 8z";
const CHECK = "M3 8.500l3.300 3.300L13 4.500";
const PLUG = "M6 2v3.500M10 2v3.500M4 5.500h8v2a4 4 0 0 1-8 0zM8 11.500V14";
const PAGE = "M9.500 2.500H4a.8.8 0 0 0-.8.8v9.400a.8.8 0 0 0 .8.800h8a.8.8 0 0 0 .8-.800V5.800zM9.500 2.500v3.300h3.300M5.800 8.600h4.400M5.800 11h2.800";
const ICON = { look: EYE, change: PENCIL, check: CHECK, use: PLUG, read: PAGE } as const;

function Step({ line }: { line: StepLine }) {
  return (
    <li>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={ICON[line.kind]} />
      </svg>
      <span>{line.text}</span>
    </li>
  );
}

/** While it works, the one line that says what it is doing; then everything it did, folded. */
function Steps({ message, run, working }: { message: ChatMessage | undefined; run: Run | undefined; working: boolean }) {
  // The first change to the original app makes a design and starts its app, which takes a few seconds.
  const first = useSession((s) => startsDesign(s.designs));
  // Timed from its saved message: before that it may only have waited its turn.
  if (working) return <WorkLine work={workOf(run, message?.steps, first)} {...(message ? { since: Date.parse(message.startedAt) } : {})} />;
  const lines = stepLines(message?.steps ?? []);
  if (!lines.length) return null;
  return (
    <details className="ed-did" data-testid="chat-did">
      <summary>What it did</summary>
      <ul className="ed-steps">
        {lines.map((l, i) => (
          <Step key={i} line={l} />
        ))}
      </ul>
    </details>
  );
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const NOWHERE: Readonly<Record<string, string>> = {};
const never = () => () => undefined;

/** The pages the frames show now: an app can open one page's address on another (`/` on `/invoices`). */
function useShownPages(): Readonly<Record<string, string>> {
  const overlay = useContext(OverlayContext);
  return useSyncExternalStore(overlay?.subscribe ?? never, () => overlay?.getState().landed ?? NOWHERE);
}

/** The pages a message changed, or with none the parts of the app: go to each, or take the change back. */
function Changes({ m }: { m: ChatMessage }) {
  const frames = useDoc((d) => d.frames);
  const shown = useShownPages();
  const fly = useFlyTo();
  const { revertSteps } = useCommands();
  const undone = useSession((s) => m.undone || (m.step !== undefined && isUndone(s.steps, s.cur, m.step)));
  const pages = m.pages ?? [];
  const parts = pages.length ? [] : [...new Set(m.files.map((f) => upper(partOf(f).replace(/^the /, ""))))];
  const step = m.step;
  return (
    <section className="ed-changes" aria-label="Changes" data-testid="chat-changes">
      <header>
        <b>Changes</b>
        {pages.length > 1 && <span>{pages.length} pages</span>}
        {undone ? (
          <span className="ed-changes-r">Undone</span>
        ) : (
          step !== undefined &&
          revertSteps && (
            <button
              type="button"
              className="v-act ed-changes-r"
              data-testid="chat-undo"
              onClick={() => revertSteps([step]).catch((e: unknown) => toast(e instanceof Error && e.message ? e.message : "Couldn't undo that"))}
            >
              Undo
            </button>
          )
        )}
      </header>
      {pages.length
        ? pages.map((p) => {
            const own = frames.filter((f) => !f.id.startsWith("option-"));
            const frame =
              own.find((f) => f.route === p.route || (!!f.route && needsExample(p.route) && matchRoute(p.route, f.route))) ??
              own.find((f) => shown[f.id]?.split("?")[0] === p.route);
            const name = frame?.name ?? p.name ?? p.route;
            return (
              <div key={p.route} className="r">
                <span>{name}</span>
                {frame && (
                  <button type="button" className="v-act" aria-label={`View ${name}`} data-testid="chat-view" onClick={() => fly(frame.id)}>
                    View
                  </button>
                )}
              </div>
            );
          })
        : parts.map((part) => (
            <div key={part} className="r">
              <span>{part}</span>
            </div>
          ))}
    </section>
  );
}

/** What the agent said, with its `code` and **bold** drawn. */
export function Said({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/);
  return <>{parts.map((p, i) => (i % 2 === 0 ? p : p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : <b key={i}>{p.slice(2, -2)}</b>))}</>;
}

const stoppedText = (m: ChatMessage) => {
  const why = m.reason === "interrupted" ? "Inspa closed before this finished." : "Stopped.";
  return m.files.length ? `${why} Part of the change may still be there.` : `${why} Nothing changed.`;
};

/** What it came to, once nothing is going and nothing waits. */
function Outcome({ m }: { m: ChatMessage }) {
  if (m.status === "stopped") return <p className="ed-said">{stoppedText(m)}</p>;
  if (m.approval?.decision === "rejected") return <p className="ed-said">You said no, so nothing changed.</p>;
  if (m.approval && !m.approval.decision) return null;
  if (m.options?.length && !m.kept)
    return (
      <p className="ed-said">
        Made {m.options.length} versions: {m.options.map((o) => o.name ?? versionName(o.letter)).join(", ")}. None was kept.
      </p>
    );
  if (!m.kept && !m.files.length && !m.added && !spoken(m.summary ?? "") && !m.headline) return <p className="ed-said">Nothing needed to change.</p>;
  return <p className="ed-said">{m.kept ? `Kept ${versionName(m.kept).toLowerCase()}.` : <Said text={spoken(m.summary ?? "") || m.headline || "Done."} />}</p>;
}

/** What you wrote; a long message folds. */
function Words({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 480 || text.split("\n").length > 9;
  return (
    <>
      <span className={long && !open ? "ed-words ed-words--cut" : "ed-words"}>{text}</span>
      {long && (
        <button type="button" className="ed-more" data-testid="chat-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}

/** A picture sent with a message: that message's alone, until it is kept for the ones after it. */
function SentPicture({ url, name }: { url: string; name?: string }) {
  const { context } = useCommands();
  return (
    <span className="ed-sent">
      <img src={url} alt={name ?? "Attached picture"} />
      {context && (
        <button type="button" data-testid="keep-picture" onClick={() => void keepPicture(context, url, name)}>
          Save as context
        </button>
      )}
    </span>
  );
}

export function ChatEntry({ item, commands, last = false }: { item: ChatItem; commands: RunsCommands; last?: boolean }) {
  const { message: m, run } = item;
  const waits = !!run && needsYou(run);
  const working = run ? isLive(run) && !waits && !(run.options && optionsDecided(run)) : m?.status === "running";
  const failed = run ? run.state === "failed" : m?.status === "error";
  const prompt = m?.prompt ?? run!.prompt;
  const drawn = drawnIn(prompt);
  const review = m?.review ?? run?.review;
  const about = run?.about ?? (m && aboutText(m));
  const changed =
    m?.status === "done" && (!!m.pages?.length || m.files.length > 0) && (!m.approval || m.approval.decision === "approved") && (!m.options || !!m.kept);
  const settled = !!m && !working && !waits && !failed && m.status !== "running" && run?.state !== "queued" && !(run?.options && !run.options.picked);
  return (
    <article className="ed-entry" data-testid="chat-entry" data-status={waits ? "waiting" : working ? "working" : (run?.state ?? m?.status)} data-run={run?.id}>
      <div className="ed-you" data-testid="chat-said">
        {m?.images?.map((i) => i.url && i.name !== "drawing.png" && <SentPicture key={i.ref} url={i.url} name={i.name} />)}
        {(about || drawn > 0) && (
          <span className="ed-about">
            {about && (
              <span className="pt-drawn" data-testid="chat-about">
                {about}
              </span>
            )}
            {drawn > 0 && (
              <span className="pt-drawn" data-testid="chat-drawings">
                {drawn === 1 ? "1 drawing" : `${drawn} drawings`}
              </span>
            )}
          </span>
        )}
        <Words text={saidText({ prompt })} />
        {review && <blockquote>{review.said[0]!.text}</blockquote>}
      </div>
      {run?.state === "queued" ? (
        <div className="ed-wait">
          <span>Waiting for the one before it</span>
          <button type="button" className="v-act" data-testid="run-cancel" onClick={() => commands.cancel?.(run.id)}>
            Cancel
          </button>
        </div>
      ) : (
        <Steps message={m} run={run} working={working && !run?.options} />
      )}
      {m?.questions
        ?.filter((q) => q.answer !== undefined)
        .map((q, i) => (
          <p key={i} className="ed-muted">
            {q.text} <b>{q.answer}</b>
          </p>
        ))}
      {run?.needs && <ApprovalCard run={run} commands={commands} />}
      {run?.question && <QuestionCard run={run} commands={commands} />}
      {run?.merge && <ClashCard run={run} commands={commands} />}
      {run?.options && !run.options.picked && !run.needs && <VersionsCard run={run} commands={commands} />}
      {failed && <FailureCard run={run} message={m} commands={commands} />}
      {settled && <Outcome m={m} />}
      {!m && run?.state === "landed" && <p className="ed-said">Done.</p>}
      {changed && (m.added ? <AddedCard m={{ ...m, added: m.added }} /> : m.kind === "prototype" ? <PrototypeCard m={m} last={last} /> : <Changes m={m} />)}
      {run?.state === "stopped" && !run.options && canResend(commands, run.id) && (
        <div className="ed-wait">
          {/* With no saved message, the agent never started. */}
          {!settled && <span>{!m && !run.message ? "Stopped. Nothing changed." : "Stopped."}</span>}
          <button type="button" className="v-act" data-testid="run-resume" onClick={() => commands.resume?.(run.id)}>
            Resume
          </button>
        </div>
      )}
    </article>
  );
}

/** The messages of the open chat: what you said, what the agent did and answered, what changed, and what it asks. */
import { ORIGINAL_APP } from "@inspa/protocol";
import { ApprovalCard, ClashCard, FailureCard, QuestionCard, useFlyTo, VersionsCard } from "../runs/cards.js";
import { saidText, spoken, versionName, type ChatItem, type ChatMessage } from "../runs/chats.js";
import { canResend, isLive, needsYou, optionsDecided, type RunsCommands } from "../runs/store.js";
import { AddedCard, PrototypeCard } from "../drafts/PrototypeCard.js";
import { matchRoute, needsExample } from "../flow/routes.js";
import { drawnIn } from "../scene/message.js";
import { useCommands, useDoc, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

const FILE = "M4 2.5h5L12.5 6v7.5H4zM9 2.5V6h3.5";
const PENCIL = "M2.5 13.5l2.5-.6 8-8L11.1 3l-8 8z";

function Step({ text, file }: { text: string; file?: string }) {
  const name = file?.split("/").pop();
  const words = file ? text.replace(file, "").trim() : text;
  return (
    <li>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        <path d={/^(Edit|Wr|Creat|Add)/.test(words) ? PENCIL : FILE} />
      </svg>
      <span title={file}>
        {words} {name && <code>{name}</code>}
      </span>
    </li>
  );
}

function Steps({ message, working, now }: { message: ChatMessage | undefined; working: boolean; now: string | undefined }) {
  const steps = message?.steps ?? [];
  // The first change to the original app makes a design and starts its app, which takes a few seconds.
  const first = useSession((s) => s.designs?.open === ORIGINAL_APP);
  const list = steps.map((s, i) => <Step key={i} text={s.activity} file={s.file} />);
  if (working)
    return (
      <ul className="ed-steps" data-testid="chat-steps">
        {list}
        {!list.length && <Step text={now ?? (first ? "Making a design for this change" : "Starting")} />}
      </ul>
    );
  if (!list.length) return null;
  return (
    <details className="ed-did" data-testid="chat-did">
      <summary>What it did</summary>
      <ul className="ed-steps">{list}</ul>
    </details>
  );
}

/** The pages (or files) a message changed: go to each, or take the change back. */
function Changes({ m }: { m: ChatMessage }) {
  const frames = useDoc((d) => d.frames);
  const fly = useFlyTo();
  const { revertSteps } = useCommands();
  const undone = useSession(
    (s) => m.undone || s.steps.some((x) => m.step !== undefined && x.reverts?.includes(m.step) && !s.steps.some((y) => y.reverts?.includes(x.n))),
  );
  const pages = m.pages ?? [];
  const count = pages.length || m.files.length;
  const step = m.step;
  return (
    <section className="ed-changes" aria-label="Changes" data-testid="chat-changes">
      <header>
        <b>Changes</b>
        <span>
          {count} {pages.length ? (count === 1 ? "page" : "pages") : count === 1 ? "file" : "files"}
        </span>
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
            const frame = frames.find(
              (f) => (f.route === p.route || (!!f.route && needsExample(p.route) && matchRoute(p.route, f.route))) && !f.id.startsWith("option-"),
            );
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
        : m.files.map((f) => (
            <div key={f} className="r" title={f}>
              <code>{f.split("/").pop()}</code>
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

/** What it came to, once nothing is going and nothing waits. */
function Outcome({ m }: { m: ChatMessage }) {
  if (m.status === "error")
    return (
      <p className="ed-said">
        <b>That didn't work.</b> {m.error}
      </p>
    );
  if (m.status === "stopped") return <p className="ed-said">Stopped.</p>;
  if (m.approval?.decision === "rejected") return <p className="ed-said">You said no, so nothing changed.</p>;
  if (m.approval && !m.approval.decision) return null;
  if (m.options && !m.kept)
    return (
      <p className="ed-said">
        Made {m.options.length} versions: {m.options.map((o) => o.name ?? versionName(o.letter)).join(", ")}. None was kept.
      </p>
    );
  return <p className="ed-said">{m.kept ? `Kept ${versionName(m.kept).toLowerCase()}.` : <Said text={spoken(m.summary ?? "") || m.headline || "Done."} />}</p>;
}

export function ChatEntry({ item, commands, last = false }: { item: ChatItem; commands: RunsCommands; last?: boolean }) {
  const { message: m, run } = item;
  const waits = !!run && needsYou(run);
  const working = run ? isLive(run) && !waits && !(run.options && optionsDecided(run)) : m?.status === "running";
  const failed = run?.state === "failed";
  const changed =
    m?.status === "done" && (!!m.pages?.length || m.files.length > 0) && (!m.approval || m.approval.decision === "approved") && (!m.options || !!m.kept);
  const settled = !!m && !working && !waits && !failed && m.status !== "running" && run?.state !== "queued" && !(run?.options && !run.options.picked);
  return (
    <article className="ed-entry" data-testid="chat-entry" data-status={waits ? "waiting" : working ? "working" : (run?.state ?? m?.status)} data-run={run?.id}>
      <div className="ed-you" data-testid="chat-said">
        {m?.images?.map((i) => i.url && i.name !== "drawing.png" && <img key={i.ref} src={i.url} alt={i.name ?? "Attached picture"} />)}
        {drawnIn(m?.prompt ?? run!.prompt) > 0 && (
          <span className="pt-drawn" data-testid="chat-drawings">
            {drawnIn(m?.prompt ?? run!.prompt) === 1 ? "1 drawing" : `${drawnIn(m?.prompt ?? run!.prompt)} drawings`}
          </span>
        )}
        {saidText(m ?? { prompt: run!.prompt, kind: "app" })}
      </div>
      {run?.state === "queued" ? (
        <div className="ed-wait">
          <span>Waiting for the one before it</span>
          <button type="button" className="v-act" data-testid="run-cancel" onClick={() => commands.cancel?.(run.id)}>
            Cancel
          </button>
        </div>
      ) : (
        <Steps message={m} working={working && !run?.options} now={run?.activity} />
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
      {failed && <FailureCard run={run} commands={commands} />}
      {settled && <Outcome m={m} />}
      {!m && run?.state === "landed" && <p className="ed-said">Done.</p>}
      {changed && (m.added ? <AddedCard m={{ ...m, added: m.added }} /> : m.kind === "prototype" ? <PrototypeCard m={m} last={last} /> : <Changes m={m} />)}
      {run?.state === "stopped" && !run.options && canResend(commands, run.id) && (
        <div className="ed-wait">
          {!settled && <span>Stopped</span>}
          <button type="button" className="v-act" data-testid="run-resume" onClick={() => commands.resume?.(run.id)}>
            Resume
          </button>
        </div>
      )}
    </article>
  );
}

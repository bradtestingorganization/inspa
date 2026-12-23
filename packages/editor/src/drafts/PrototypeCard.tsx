/** What the chat shows for a prototype: its steps, what can be done next, what was added, and ideas for a first one. */
import { useState } from "react";
import { compose } from "../composer/compose.js";
import type { Frame } from "../doc.js";
import type { ChatMessage } from "../runs/chats.js";
import { useCommands, useDoc, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { useLookAt, useShow } from "./lookAt.js";
import { PrototypeMenu } from "./PrototypePanel.js";
import { prototypeOfFiles, prototypes, usePrototypes, type Prototype } from "./prototypes.js";
import "./prototypes.css";

const why = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

/** "Your app", or the violet "Prototype". */
export const StepTag = ({ ours }: { ours: boolean }) => (ours ? <span className="pt-tag">Prototype</span> : <span className="pt-app">Your app</span>);

const pretendText = (doc: Prototype["doc"]) => {
  const what = doc.pretend.map((p) => p.what);
  if (!what.length) return null;
  const all = what.length === 1 ? what[0]! : `${what.slice(0, -1).join(", ")} and ${what.at(-1)!.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`;
  return `${all} ${what.length === 1 ? "is" : "are"} pretend for now.`;
};

/** Under a message that made a prototype (with its steps) or changed it. `last`: the chat's newest message. */
export function PrototypeCard({ m, last }: { m: ChatMessage; last: boolean }) {
  const proto = usePrototypes((s) => prototypeOfFiles(s.list, m.files));
  const look = useLookAt();
  const { prototypes: cmd, revertSteps } = useCommands();
  const [busy, setBusy] = useState(false);
  const undone = useSession(
    (s) => m.undone || s.steps.some((x) => m.step !== undefined && x.reverts?.includes(m.step) && !s.steps.some((y) => y.reverts?.includes(x.n))),
  );
  if (!proto) return null;
  const { slug, doc, takes = [], picked } = proto;
  const made = m.prompt.startsWith("New screen: ");
  const step = m.step;
  const play = (
    <button type="button" className="ip-kit-btn ip-kit-btn--primary" data-testid="prototype-play" onClick={() => prototypes.setState({ playing: slug })}>
      Play
    </button>
  );
  if (undone) return <p className="ed-muted">Undone</p>;
  return (
    <section className="pt-chat" aria-label={doc.title} data-testid="prototype-card" data-slug={slug}>
      {made && (
        <ol className="pt-steps" data-testid="prototype-steps">
          {doc.steps.map((s, i) => (
            <li key={s.id}>
              <button type="button" onClick={() => proto && look(proto, s.id)}>
                <span className="pt-n">{i + 1}</span>
                <span className="t">{s.name}</span>
                <StepTag ours={!!s.screen} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {made && pretendText(doc) && <p className="ed-muted">{pretendText(doc)}</p>}
      <div className="pt-acts">
        {play}
        {made ? (
          <button type="button" className="ip-kit-btn" data-testid="prototype-add" onClick={() => prototypes.setState({ adding: slug })}>
            Add to app
          </button>
        ) : (
          <>
            {step !== undefined && revertSteps && (
              <button
                type="button"
                className="ip-kit-btn"
                data-testid="prototype-undo"
                onClick={() => revertSteps([step]).catch((e: unknown) => toast(why(e, "Couldn't undo that")))}
              >
                Undo
              </button>
            )}
            {last && cmd && (takes.length < 2 || picked) && (
              <button
                type="button"
                className="ip-kit-btn"
                disabled={busy}
                data-testid="prototype-versions"
                onClick={() => {
                  setBusy(true);
                  cmd
                    .versions(slug)
                    .catch((e: unknown) => toast(why(e, "The versions weren't made")))
                    .finally(() => setBusy(false));
                }}
              >
                {busy ? "Making them…" : "Try three versions"}
              </button>
            )}
          </>
        )}
        <PrototypeMenu proto={proto} />
      </div>
      {last && takes.length > 1 && !picked && (
        <p className="ed-muted">Its {takes.length} versions are side by side on the canvas. Press Pick on the one you want.</p>
      )}
      {last && !made && (
        <p className="ed-muted">
          When you like it, press{" "}
          <button type="button" className="pt-link-btn" data-testid="prototype-add" onClick={() => prototypes.setState({ adding: slug })}>
            Add to app
          </button>{" "}
          or just ask me to.
        </p>
      )}
    </section>
  );
}

/** A prototype joined the app: its files, and what a developer still has to do. */
export function AddedCard({ m }: { m: ChatMessage & { added: NonNullable<ChatMessage["added"]> } }) {
  const { name, files, developer } = m.added;
  const frames = useDoc((d) => d.frames);
  const show = useShow();
  const { openSource, revertSteps } = useCommands();
  // A step that was undone and then replaced by a new change is gone, and its message has none.
  const undone = useSession(
    (s) =>
      m.undone ||
      m.step === undefined ||
      s.steps.some((x) => m.step !== undefined && x.reverts?.includes(m.step) && !s.steps.some((y) => y.reverts?.includes(x.n))),
  );
  const step = m.step;
  const pageAt = (route?: string) => route && frames.find((f) => f.route === route && !f.id.startsWith("proto:"));
  return (
    <>
      <section className="ed-changes" aria-label="Changes" data-testid="prototype-added">
        <header>
          <b>Changes</b>
          <span>
            {files.length} {files.length === 1 ? "file" : "files"}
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
                onClick={() => revertSteps([step]).catch((e: unknown) => toast(why(e, "Couldn't undo that")))}
              >
                Undo
              </button>
            )
          )}
        </header>
        {files.map(({ file, isNew, route }) => {
          const page = pageAt(route);
          const view = page ? () => show([page]) : !isNew && openSource ? () => openSource(`${file}:1`) : null;
          return (
            <div key={file} className="r" title={file}>
              <code>{file.split("/").pop()}</code>
              {isNew && <span className="pt-new">New</span>}
              {view && (
                <button type="button" className="v-act" aria-label={`View ${page ? page.name : file}`} data-testid="chat-view" onClick={view}>
                  View
                </button>
              )}
            </div>
          );
        })}
      </section>
      {!undone && developer.length > 0 && (
        <div className="ed-ask" data-testid="prototype-developer">
          <b>
            {developer.length} {developer.length === 1 ? "thing" : "things"} for a developer
          </b>
          <p>
            {developer.join(". ")}. Your pull request lists {developer.length === 1 ? "it" : "them"}.
          </p>
        </div>
      )}
      {!undone && <p className="ed-muted">{name} left the canvas. Undo here or in History brings the prototype back.</p>}
    </>
  );
}

/** The app's own pages on the canvas. */
export const appPages = (frames: readonly Frame[]): Frame[] =>
  frames.filter((f) => f.route.startsWith("/") && !f.route.startsWith("/__inspa") && !f.id.startsWith("proto:") && !f.id.startsWith("option-"));

/** Signing in, errors and small print: nothing to try there while the app has other pages. */
const SIDE_PAGE = /^\/(\d{3}|errors?|sign-?(in|up)|log-?(in|out)|register|otp|verify|(forgot|reset)-password|privacy|terms|help)([-/\d]|$)|\/:/i;

/** What to try, made of the app's own pages. */
export function prototypeIdeas(frames: readonly Frame[]): { text: string; page: Pick<Frame, "id" | "name"> }[] {
  const pages = appPages(frames);
  const work = pages.filter((f) => !SIDE_PAGE.test(f.route));
  const [a, b = a, c = b] = work.length ? work : pages;
  if (!a || !b || !c) return [];
  return [
    { text: `Let people do the main thing on ${a.name} without leaving it`, page: a },
    { text: `Show the details of one item on ${b.name} in a side panel`, page: b },
    { text: `Walk someone through ${c.name} the first time they open it`, page: c },
  ];
}

/** The empty chat with Prototype picked. */
export function NewPrototype({ frames }: { frames: readonly Frame[] }) {
  return (
    <>
      <b>What should we try?</b>
      <p>Say what people should be able to do. Claude builds it from your own components, on top of your real pages.</p>
      <div className="ed-chat-try" data-testid="new-prototype">
        {prototypeIdeas(frames).map(({ text, page }) => (
          <button
            key={text}
            type="button"
            className="ed-chat-s pt-idea"
            data-testid="chat-suggestion"
            onClick={() => compose({ text, target: { frameId: page.id, name: page.name } })}
          >
            {text}
          </button>
        ))}
      </div>
      <p>
        <button type="button" className="pt-link-btn" data-testid="prototype-stages" onClick={() => prototypes.setState({ stages: true })}>
          How an idea gets into your app
        </button>
      </p>
    </>
  );
}

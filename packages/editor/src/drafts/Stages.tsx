/** How an idea gets into your app: a message, a prototype, normal code. Opened from the empty chat with Prototype picked. */
import { useEffect, type ReactNode } from "react";
import { compose } from "../composer/compose.js";
import { canHandOff, openHandoff } from "../keys.js";
import { useCommands, useDoc, useSessionApi, useViewApi } from "../stores.js";
import { appPages, prototypeIdeas } from "./PrototypeCard.js";
import { prototypes, stepFrameId, usePrototypes } from "./prototypes.js";
import "./prototypes.css";

export function Stages() {
  const view = useViewApi();
  const session = useSessionApi();
  const commands = useCommands();
  const frames = useDoc((d) => d.frames);
  const newest = usePrototypes((s) => s.list.at(-1));
  const pages = appPages(frames);
  const example = prototypeIdeas(frames)[0]?.text ?? "Let people do something new here";
  const screen = newest?.doc.steps.find((s) => s.screen);
  const page = pages[0]?.src ?? null;
  const onClose = () => prototypes.setState({ stages: false });
  const pr = canHandOff(session, commands);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="pt-stages" role="dialog" aria-modal="true" aria-labelledby="pt-stages-t" data-testid="stages">
      <header>
        <h2 id="pt-stages-t">How an idea gets into your app</h2>
        <button type="button" className="ip-kit-btn" onClick={onClose} autoFocus data-testid="stages-close">
          Close
        </button>
      </header>
      <div className="pt-cols">
        <Column
          title="You ask"
          rows={[
            ["What it is", "A message in the chat"],
            ["What you do", "Say what people should be able to do"],
            ["You can add", "A picture or a drawing"],
            ["In your pull request", "Nothing"],
          ]}
          action={
            <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => (onClose(), compose({ text: "", where: "prototype" }))}>
              Ask for a prototype
            </button>
          }
        >
          <div className="pt-ask">
            <p>{example}</p>
            <div>
              Ask for a change
              <span className="pt-tag">Prototype</span>
            </div>
          </div>
        </Column>
        <Column
          title="Claude makes a prototype"
          rows={[
            ["What it is", "Real code, built from your components"],
            ["What you do", "Click through it, and keep asking for changes"],
            ["Data", "Your app's, or sample data"],
            ["In your pull request", "Not until you add it"],
          ]}
          action={
            newest && (
              <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => (onClose(), prototypes.setState({ adding: newest.slug }))}>
                Add to app
              </button>
            )
          }
        >
          <Picture src={(newest && screen && frames.find((f) => f.id === stepFrameId(newest.slug, screen.id))?.src) || page} ours />
        </Column>
        <Column
          title="It joins your app"
          rows={[
            ["What it is", "Normal code in your page files"],
            ["What you do", "Edit it by hand, or ask for changes"],
            ["Data", "Your app's"],
            ["In your pull request", "Yes"],
          ]}
          action={
            pr && (
              <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => (onClose(), openHandoff(view, commands))}>
                Create PR
              </button>
            )
          }
        >
          <Picture src={page} />
        </Column>
      </div>
    </div>
  );
}

function Column({ title, rows, action, children }: { title: string; rows: [string, string][]; action: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {action}
    </section>
  );
}

/** A small live picture of one of the app's own pages. */
const Picture = ({ src, ours }: { src: string | null; ours?: boolean }) => (
  <div className="pt-pic" data-ours={ours ? "" : undefined}>
    {src && <iframe src={src} title="" inert tabIndex={-1} />}
  </div>
);

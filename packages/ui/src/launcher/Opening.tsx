/**
 * Opening a project: how far it is, what the app prints, and what a set-up step asks. When it stops, why, and the ways
 * forward. The order of the steps is open-project.ts; a step that waits for the person is drawn under its own line.
 */
import { CheckIcon, Dialog } from "@inspa/editor/settings";
import { useEffect, useRef, type ReactNode } from "react";
import { folderName } from "./context.js";
import type { ProjectPages } from "./projects.js";
import type { OpenProgress, StepState } from "./open-project.js";
import { Stopped } from "./Stopped.js";

export interface OpenFailure {
  message: string;
  /** The folder was refused: no step after reading it has run. */
  unread?: boolean;
  /** The address that was tried. */
  url?: string;
}

type RowState = StepState | "running";
const SAID: Record<RowState, string> = { pending: "Not started", running: "Now", done: "Done", "needs-you": "Waiting for you", failed: "Stopped" };

function Row({ id, title, state, detail, children }: { id?: string; title: string; state: RowState; detail?: string; children?: ReactNode }) {
  return (
    <li data-step={id} data-state={state} aria-current={state === "pending" || state === "done" ? undefined : "step"}>
      <span className="hm-mark-step" role="img" aria-label={SAID[state]}>
        {state === "done" ? <CheckIcon /> : state === "failed" || state === "needs-you" ? "!" : null}
      </span>
      <span>{title}</span>
      {detail ? <span className="st-muted st-small">{detail}</span> : null}
      {children ? <div className="hm-step">{children}</div> : null}
    </li>
  );
}

export function Opening({
  path,
  name,
  progress,
  step,
  pages,
  failure,
  hidden,
  onCancel,
  onHide,
  onRetry,
}: {
  path: string;
  name?: string;
  progress: OpenProgress;
  /** The set-up step on screen. */
  step: ReactNode;
  /** What was found in the code so far. */
  pages: ProjectPages | null;
  failure: OpenFailure | null;
  hidden: boolean;
  onCancel: () => void;
  onHide: () => void;
  onRetry: (url?: string) => void;
}) {
  const { phase, items, current } = progress;
  const title = name ?? folderName(path);
  const crashed = items.some((i) => i.id === "devserver" && i.state === "failed");
  const heading = useRef<HTMLHeadingElement>(null);
  const said = failure ? `${title} didn't open` : crashed ? `${title} stopped while starting` : `Opening ${title}`;
  // Said to a screen reader, and a keyboard starts from here, each time the dialog turns into something else.
  useEffect(() => heading.current?.focus(), [said, phase === "step" ? current : null]);

  // The row it stopped at holds why; the ones after it never ran, so none of them is ticked.
  const stoppedAt = !failure ? null : failure.unread ? "read" : failure.url ? "app" : "canvas";
  const why = failure ? <Stopped project={title} reason={failure.message} url={failure.url} onRetry={() => onRetry()} onUrl={onRetry} /> : null;
  const app: RowState =
    stoppedAt === "read"
      ? "pending"
      : stoppedAt === "app"
        ? "failed"
        : (items.find((i) => i.id === "devserver")?.state ?? (phase === "opening" ? "done" : "pending"));
  const opening = phase === "opening";
  const found = pages?.pages.length;
  return (
    <Dialog label={said} top={failure || crashed ? 130 : 170} width={failure || crashed ? 500 : 480} hidden={hidden} testId="launcher-setup" onClose={onCancel}>
      <div>
        <h2 ref={heading} tabIndex={-1}>
          {said}
        </h2>
        <p className="st-mono st-muted">{path}</p>
      </div>
      <ol className="hm-steps" data-phase={failure ? "failed" : phase}>
        <Row
          title="Reading the project"
          state={stoppedAt === "read" ? "failed" : phase === "checking" ? "running" : "done"}
          detail={stoppedAt === "read" ? undefined : pages?.stack.join(", ")}
        >
          {stoppedAt === "read" ? why : null}
        </Row>
        {items
          .filter((i) => i.id !== "devserver")
          .map((i) => (
            <Row key={i.id} id={i.id} title={i.title} state={i.state}>
              {i.id === current && phase === "step" ? step : null}
            </Row>
          ))}
        <Row id="devserver" title="Starting your app" state={app}>
          {stoppedAt === "app" ? why : current === "devserver" && phase === "step" ? step : null}
        </Row>
        {crashed ? null : (
          <>
            <Row
              title="Finding its pages"
              state={!opening || stoppedAt === "read" || stoppedAt === "app" ? "pending" : pages ? "done" : failure ? "pending" : "running"}
              detail={opening && !failure && found !== undefined ? (found ? `${found} page${found === 1 ? "" : "s"}` : "None yet") : undefined}
            />
            <Row title="Opening the canvas" state={stoppedAt === "canvas" ? "failed" : !failure && opening && pages ? "running" : "pending"}>
              {stoppedAt === "canvas" ? why : null}
            </Row>
          </>
        )}
      </ol>
      <div className="st-line hm-foot">
        {failure || crashed ? null : <p className="st-muted grow">Opening a project changes no files.</p>}
        <button type="button" className="st-btn" onClick={onCancel}>
          {failure || crashed ? "Back to Home" : "Cancel"}
        </button>
        {failure || crashed || items.some((i) => i.state === "needs-you" || i.state === "failed") ? null : (
          <button type="button" className="st-btn" onClick={onHide}>
            Keep going in the background
          </button>
        )}
      </div>
    </Dialog>
  );
}

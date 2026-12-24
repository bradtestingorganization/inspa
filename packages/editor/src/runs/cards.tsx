/**
 * What a message in Chat can ask of you: a held change, a question, two changes that clashed, one that didn't work, and
 * the versions of a page. Each card sits under the message it belongs to (panels/ChatMessages.tsx).
 */
import { useEffect, useState } from "react";
import "@inspa/kit/runs.css";
import "./runs.css";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import { useDocApi, useView, useViewApi } from "../stores.js";
import { approvalSummary, approvalTitle, sharedWords } from "./approval.js";
import type { ChatMessage, ChatsHost } from "./chats.js";
import { RowMenu } from "../surfaces/RowMenu.js";
import { versionName, versionNumber } from "./chats.js";
import type { CheckRow } from "./check.js";
import { clashLabels } from "./clash.js";
import { failedOf, failureKind, failureWhere, failureWords, triedFixLine } from "./failure.js";
import { RunBlast } from "./RunBlast.js";
import { canResend, optionsDecided, type Run, type RunsCommands, type RunsStore } from "./store.js";

export interface RunsHost {
  store: RunsStore;
  commands: RunsCommands;
  /** The design's saved chats. */
  chats?: ChatsHost;
}

/** Moves the camera to a frame of the canvas and picks it. */
export function useFlyTo(): (frameId: string) => void {
  const view = useViewApi();
  const doc = useDocApi();
  return (frameId) => {
    const f = doc.getState().frames.find((x) => x.id === frameId);
    if (!f) return;
    const size = { w: window.innerWidth, h: window.innerHeight };
    view.getState().select(f.id);
    createPanelCamera(view, () => size).fly(flyTarget(view.getState().camera, f, size.w, size.h, null));
  };
}

const Refused = ({ run }: { run: Run }) =>
  run.needsError ? (
    <div className="ed-ask-error" role="alert" data-testid="run-error">
      {run.needsError}
    </div>
  ) : null;

/** A held change: what it would do, and whether it may. */
export function ApprovalCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const a = run.needs!;
  const summary = approvalSummary(a);
  const title = approvalTitle(a);
  const files = a.files ?? [];
  // Only a shared part to ask about: the answer is where, not whether. With another reason beside it, both are said.
  const where = a.reasons.includes("shared") && approvalTitle(a) === approvalTitle({ ...a, reasons: ["shared"] });
  const everyPage = [...new Set((a.shared ?? []).flatMap((p) => p.pages))];
  return (
    <div className="ed-ask" data-testid="run-approval" data-run={run.id} role="group" aria-label={title}>
      <p>
        <b>{title}</b> {!where && summary} {a.shared && sharedWords(a)} {where ? a.onlyHere && "Change it everywhere?" : "Go ahead?"}
      </p>
      <RunBlast files={a.files} route={run.route} {...(everyPage.length ? { pages: everyPage } : {})} />
      {(files.length > 0 || !!a.dependencies?.length) && (
        <details className="ed-ask-more">
          <summary>What would change</summary>
          <ul data-testid="run-approval-files">
            {files.map((f) => (
              <li key={f}>{f}</li>
            ))}
            {a.dependencies?.map((d) => (
              <li key={`dep:${d}`}>Adds {d}</li>
            ))}
          </ul>
        </details>
      )}
      <Refused run={run} />
      <div className="a">
        {where && !a.onlyHere && commands.onlyHere && canResend(commands, run.id) && (
          <button type="button" className="v-act v-act--primary" data-testid="run-only-here" onClick={() => commands.onlyHere!(run.id)}>
            Only here
          </button>
        )}
        <button
          type="button"
          className={where && !a.onlyHere ? "v-act" : "v-act v-act--primary"}
          data-testid="run-allow"
          disabled={!commands.approve}
          onClick={() => commands.approve?.(run.id)}
        >
          {where ? "Everywhere" : "Yes, go ahead"}
        </button>
        {a.reasons.includes("behaviour") && commands.lookOnly && canResend(commands, run.id) && (
          <button type="button" className="v-act" data-testid="run-look-only" onClick={() => commands.lookOnly!(run.id)}>
            Only change the look
          </button>
        )}
        <button type="button" className="v-act" data-testid="run-skip" disabled={!commands.skip} onClick={() => commands.skip?.(run.id)}>
          {where ? "Don't change it" : "No"}
        </button>
      </div>
    </div>
  );
}

/** What didn't work, where that leaves the page, and the one thing to do about it. */
export function FailureCard({ run, message, commands }: { run?: Run | undefined; message?: ChatMessage | undefined; commands: RunsCommands }) {
  const view = useViewApi();
  const f = failedOf(run, message);
  // A chat read back after a reload doesn't say which agent ran, so it isn't named.
  const w = failureWords(failureKind(f), run ? agentShort(run.agent) : "AI");
  const whole = (f.error ?? "").trim();
  const again = !!run && canResend(commands, run.id);
  const retry = again && commands.retry && (
    <button type="button" className={`v-act${w.next === "retry" ? " v-act--primary" : ""}`} data-testid="run-retry" onClick={() => commands.retry?.(run.id)}>
      Try again
    </button>
  );
  return (
    <div className="ed-ask ed-ask--fail" data-testid="run-failure" data-run={run?.id} role="group" aria-label={w.title}>
      <p>
        <b>{w.title}</b> <span data-testid="run-failure-where">{failureWhere(run ?? { left: message?.files })}</span> {w.todo}
      </p>
      {run && triedFixLine(run) && <p data-testid="run-failure-tried">{triedFixLine(run)}</p>}
      {w.details && whole && (
        <details className="ed-ask-more">
          <summary data-testid="run-see-error">Details</summary>
          <pre data-testid="run-failure-whole">{whole}</pre>
        </details>
      )}
      {run && <Refused run={run} />}
      <div className="a">
        {w.next === "retry" && retry}
        {w.next === "agents" && (
          <button
            type="button"
            className="v-act v-act--primary"
            data-testid="run-agents"
            onClick={() => view.getState().openSheet("settings", "agents", w.label === "Sign in" ? "signin" : undefined)}
          >
            {w.label}
          </button>
        )}
        {w.next === "fix" && again && commands.fix && (
          <button type="button" className="v-act v-act--primary" data-testid="run-fix" onClick={() => commands.fix?.(run.id)}>
            {w.label}
          </button>
        )}
        {w.next !== "retry" && retry}
        {run?.held && commands.undo && (
          <button type="button" className="v-act" data-testid="run-undo-step" onClick={() => commands.undo?.(run.id)}>
            Leave it
          </button>
        )}
      </div>
    </div>
  );
}

/** "Claude" for Claude Code; the made-up agent of tests has no name of its own. */
const agentShort = (agent: string | undefined) => (!agent || agent === "Fake agent" ? "Claude" : agent.replace(/ Code$/, ""));

/** What the agent asks, its own suggestions as buttons, and a field for any other answer. The run waits. */
export function QuestionCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const q = run.question!;
  const [text, setText] = useState("");
  const send = (a: string) => a.trim() && commands.answer?.(run.id, q.id, a.trim());
  return (
    <form
      className="ed-ask"
      data-testid="run-question"
      data-run={run.id}
      aria-label={`${agentShort(run.agent)} asks`}
      onSubmit={(e) => {
        e.preventDefault();
        send(text);
      }}
    >
      <p data-testid="run-question-text">
        <b>{q.text}</b>
      </p>
      {!!q.quickAnswers?.length && (
        <div className="a">
          {q.quickAnswers.map((a, i) => (
            <button key={a} type="button" className={`v-act${i ? "" : " v-act--primary"}`} data-testid="run-quick-answer" onClick={() => send(a)}>
              {a}
            </button>
          ))}
        </div>
      )}
      <div className="ed-ask-line">
        <input aria-label="Your answer" data-testid="run-answer" value={text} placeholder="Something else" onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="v-act" data-testid="run-answer-send" disabled={!text.trim()}>
          Answer
        </button>
      </div>
      <Refused run={run} />
    </form>
  );
}

/** Two changes to one element: both, side by side, never a silent overwrite. */
export function ClashCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const m = run.merge!;
  const l = clashLabels(m);
  // One pick per clash: the buttons go quiet until the server answers (a refusal comes back as needsError).
  const [picked, setPicked] = useState(false);
  useEffect(() => setPicked(false), [m, run.needsError]);
  const act = (choice: Parameters<NonNullable<RunsCommands["resolve"]>>[1], label: string, testid: string, primary = false) => (
    <button
      type="button"
      className={`v-act${primary ? " v-act--primary" : ""}`}
      data-testid={testid}
      disabled={!commands.resolve || picked}
      onClick={() => {
        setPicked(true);
        commands.resolve?.(run.id, choice);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="ed-ask" data-testid="run-clash" data-run={run.id} role="group" aria-label="Two changes clashed">
      <p>
        <b>Two changes clashed on {m.element}.</b> Which one stays?
      </p>
      <div data-testid="run-clash-ours">
        {l.ours}
        <pre>{m.ours.source}</pre>
      </div>
      <div data-testid="run-clash-theirs">
        {l.theirs}
        <pre>{m.theirs.source}</pre>
      </div>
      <Refused run={run} />
      <div className="a">
        {act("keep-ours", l.keepOurs, "run-keep-ours", true)}
        {act("keep-theirs", l.keepTheirs, "run-keep-theirs")}
        {act("combine", "Combine both", "run-combine-clash")}
        {act("send-back", "Try again", "run-send-back-clash")}
      </div>
    </div>
  );
}

/** The versions of a page, waiting for a pick: a row goes to one on the canvas, where Keep this is. */
export function VersionsCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const o = run.options!;
  const fly = useFlyTo();
  const selected = useView((s) => s.selected);
  const done = o.items.filter((i) => !i.failed);
  const shown = done.find((i) => (i.frameIds ?? [i.frameId]).includes(selected ?? "")) ?? null;
  if (optionsDecided(run))
    return (
      <p className="ed-said">{o.picked ? `Kept ${versionName(o.items.find((i) => i.id === o.picked)?.letter ?? "A").toLowerCase()}.` : "Kept as it is."}</p>
    );
  return (
    <div className="ed-versions" data-testid="run-options" data-run={run.id} role="group" aria-label="Versions">
      <p className="ed-said">
        Here {done.length === 1 ? "is one" : `are ${COUNT[done.length] ?? done.length}`}. {done.length < ASKED && "The rest didn't finish. "}Each one is real
        code, so you can click around in it.
      </p>
      <div className="ed-versions-list">
        {o.items.map((i) => (
          <div key={i.id} className="ed-version-row">
            <button
              type="button"
              className="ed-version"
              data-testid="run-option"
              data-option={i.id}
              aria-pressed={i === shown}
              disabled={!!i.failed}
              onClick={() => fly(i.frameId)}
            >
              <b>{versionNumber(i.letter)}</b> <span>{i.failed ? "Didn't finish" : (i.headline ?? "Ready")}</span>
            </button>
            {commands.drop && !o.busy && (
              <RowMenu
                label={`More for ${versionName(i.letter).toLowerCase()}`}
                testId="run-option-more"
                className="ed-more--quiet"
                items={[{ id: "delete", label: "Delete version", danger: true, run: () => commands.drop!(run.id, i.id) }]}
              />
            )}
          </div>
        ))}
      </div>
      <div className="a">
        {commands.combine &&
          shown &&
          done
            .filter((i) => i !== shown)
            .map((i) => (
              <button
                key={i.id}
                type="button"
                className="v-act"
                data-testid="run-option-mix"
                disabled={o.busy}
                onClick={() => commands.combine!(run.id, [shown.id, i.id])}
              >
                Mix {versionNumber(shown.letter)} with {versionNumber(i.letter)}
              </button>
            ))}
        <button type="button" className="v-act" data-testid="run-option-none" disabled={!commands.keep || o.busy} onClick={() => commands.keep?.(run.id)}>
          Keep it as it is
        </button>
      </div>
      <p className="ed-muted">
        {shown ? "" : "Pick a version to mix it with another. "}Only the one you keep stays in your code. A new message changes the page as it is now, so keep
        one first to build on it.
      </p>
      {o.busy && (
        <p className="ed-muted" role="status">
          Working on it…
        </p>
      )}
      {o.error && (
        <div className="ed-ask-error" role="alert">
          {o.error}
        </div>
      )}
    </div>
  );
}
/** How many versions a message asks for (the host sends `n: 3`). */
const ASKED = 3;
const COUNT: Readonly<Record<number, string>> = { 2: "two", 3: "three", 4: "four", 5: "five" };

/** The check pass of a step (Edited → Check → Retry 1 → Check), in History. */
export function CheckRows({ rows }: { rows: CheckRow[] }) {
  return (
    <ol className="v-steps ed-run-steps" data-testid="run-checks" aria-label="Check pass">
      {rows.map((r) => (
        <li key={r.n} className={r.retry ? "retry" : undefined}>
          <span className="r">{r.n}</span>
          <span>
            <b>{r.verb}</b> {r.text}
          </span>
          {r.result ? <span className={r.result.ok ? "ok" : "no"}>{r.result.text}</span> : <span />}
        </li>
      ))}
    </ol>
  );
}

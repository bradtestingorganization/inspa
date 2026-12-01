/**
 * RN-1 the runs pill, RN-2 the runs tray and RN-3 the run cards (#610, master doc › Canvas screens › E11 Runs), on
 * the kit's v2 runs classes (@inspa/kit/runs.css). The pill sits 8 px above the composer's top-left corner; until the
 * composer (#609) exports its anchor, it uses CM-1's geometry (48 px tall, 12 px from the bottom, centred) and the
 * composer's widest width. The tray opens upward from the pill, so neither covers the composer.
 *
 * A polite live region says when a run lands or needs you (E14 SY-2).
 */
import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore } from "zustand";
import "@inspa/kit/menu.css";
import "@inspa/kit/shell.css";
import "@inspa/kit/runs.css";
import "./runs.css";
import { runsAnchor, useComposerAnchor } from "../composer/anchor.js";
import { useDocApi, useSession, useView, useViewApi } from "../stores.js";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import {
  canResend,
  pillCounts,
  pillParts,
  runCost,
  runGroups,
  runMeta,
  simpleList,
  SOLO,
  STATE_WORD,
  type Run,
  type RunsCommands,
  type RunsStore,
} from "./store.js";
import { checkRows, checkWord, scoreMiss, scoreText, type CheckRow } from "./check.js";
import { allowLabel, approvalRule, approvalSummary, approvalTitle } from "./approval.js";
import { closeCompare, openCompare } from "../surfaces/compare.js";
import { errorLine, failureTitle, failureWhere, triedFixLine } from "./failure.js";
import { useRunsKeys } from "./useRunsKeys.js";
import { useLiquid } from "../useLiquid.js";

export interface RunsHost {
  store: RunsStore;
  commands: RunsCommands;
}

/** Re-render every second while something on the pill can time out (the landed fade). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return active ? now : Date.now();
}

export function Runs({ host }: { host: RunsHost }) {
  const { store, commands } = host;
  const runs = useStore(store, (s) => s.runs);
  const paused = useStore(store, (s) => s.paused);
  const open = useStore(store, (s) => s.trayOpen);
  const said = useStore(store, (s) => s.said);
  const hidden = useView((s) => s.chromeHidden);
  // A draft file (no repo) draws the Simple column of E11 (SY-3): the depth follows the file.
  const simple = useView((s) => s.depth === "simple");
  const you = useSession((s) => s.you?.id ?? SOLO);
  const pill = useRef<HTMLButtonElement>(null);
  const now = useNow(runs.length > 0);
  const counts = pillCounts({ runs, paused }, now);
  // Always there: the runs are one click away at the bottom left, above History, not only while something runs.
  const shown = true;
  useRunsKeys(store, commands, you, pill);
  // Anchored on the composer's top-left corner (its published rect follows the placement logic); the CSS corner is the fallback.
  const at = useComposerAnchor();

  const close = useCallback(
    (focusPill: boolean) => {
      store.getState().setTray(false);
      if (focusPill) pill.current?.focus();
    },
    [store],
  );

  return (
    <div
      className="ed-runs"
      data-hidden={hidden || undefined}
      data-anchored={at ? "" : undefined}
      style={at ? runsAnchor(at) : undefined}
    >
      <div className="ed-sr" aria-live="polite" data-testid="runs-live" key={said.n}>
        {said.text}
      </div>
      {open && <Tray host={host} you={you} now={now} onClose={close} pill={pill} />}
      {shown && (
        <button
          ref={pill}
          type="button"
          className={`v-runpill ed-runpill${counts.failed && !counts.running ? " v-runpill--fail" : ""}`}
          data-testid="runs-pill"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+J"
          title="Runs (⌘J)"
          onClick={() => store.getState().setTray(!open)}
        >
          {pillParts(counts, simple).map((p) =>
            p.key === "needs" ? (
              <span key={p.key} className="nd">
                <span className="v-dot" aria-hidden="true" />
                {p.text}
              </span>
            ) : (
              <span key={p.key} className="ed-runpill-part">
                {p.key === "running" && <span className="v-ring" aria-hidden="true" />}
                {p.key === "queued" && <span className="v-ring v-ring--q" aria-hidden="true" />}
                {p.text}
              </span>
            ),
          )}
          {!pillParts(counts, simple).length && <span>Runs</span>}
        </button>
      )}
    </div>
  );
}

function Tray({
  host,
  you,
  now,
  onClose,
  pill,
}: {
  host: RunsHost;
  you: string | null;
  now: number;
  onClose: (focusPill: boolean) => void;
  pill: React.RefObject<HTMLButtonElement | null>;
}) {
  const { store, commands } = host;
  const runs = useStore(store, (s) => s.runs);
  const filter = useStore(store, (s) => s.filter);
  const paused = useStore(store, (s) => s.paused);
  const [landedOpen, setLandedOpen] = useState(false);
  const simple = useView((s) => s.depth === "simple");
  const tray = useRef<HTMLDivElement>(null);
  // The run stack opens out of the composer's edge on the glide spring (V3-01 › enter); liquid sets data-state and
  // data-motion. It unmounts at once when it closes (its liquid exit comes with the V3 run stack, P7).
  useLiquid(tray, false, { spring: "glide", origin: "50% 100%" });
  const g = runGroups(runs, filter, you, now);
  const mine = runs.filter((r) => r.by === you && (r.state === "running" || r.state === "waiting" || r.state === "landing")).map((r) => r.id);

  // Focus moves into the tray once, when it opens; the pill's clock re-renders it every second.
  useEffect(() => {
    tray.current?.focus();
  }, []);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (tray.current?.contains(t) || pill.current?.contains(t)) return;
      onClose(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onClose, pill]);

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };

  return (
    <div ref={tray} className="v-tray ed-tray" role="dialog" aria-label="Runs" tabIndex={-1} data-testid="runs-tray" onKeyDown={onKey}>
      <div className="hd">
        <b>Runs</b>
        <div className="v-seg" role="group" aria-label="Whose runs">
          <button type="button" aria-pressed={filter === "everyone"} data-testid="runs-everyone" onClick={() => store.getState().setFilter("everyone")}>
            Everyone
          </button>
          <button type="button" aria-pressed={filter === "mine"} data-testid="runs-mine" onClick={() => store.getState().setFilter("mine")}>
            Mine
          </button>
        </div>
      </div>
      <div className="ctl">
        {!simple && (
          <button type="button" className="v-act" data-testid="runs-pause" aria-pressed={paused} onClick={() => store.getState().setPaused(!paused)}>
            {paused ? "Resume queue" : "Pause queue"}
          </button>
        )}
        <button
          type="button"
          className="v-act"
          data-testid="runs-stop-mine"
          aria-keyshortcuts="Meta+Period"
          disabled={!commands.stop || !mine.length}
          onClick={() => commands.stop?.(mine)}
        >
          Stop mine ⌘.
        </button>
      </div>
      {simple ? (
        // SY-3, E11 RN-2 Simple: one list, newest first; no groups and no queue controls.
        <section className="ed-runs-group" data-testid="runs-list" aria-label="Today">
          {simpleList(runs, filter, you, now).map((r) => (
            <RunCard key={r.id} run={r} host={host} you={you} />
          ))}
        </section>
      ) : (
        <>
          <Group id="needs" title="Needs you" runs={g.needs} host={host} you={you} />
          <Group id="running" title="Running" runs={g.running} host={host} you={you} />
          <Group id="queued" title="Queued" runs={g.queued} host={host} you={you} />
          <Group id="failed" title="Didn't land" runs={g.failed} host={host} you={you} />
          <button type="button" className="v-gh" aria-expanded={landedOpen} data-testid="runs-group-ended" onClick={() => setLandedOpen(!landedOpen)}>
            Landed today
            <span className="r">
              {g.ended.length > 0 && `${g.ended.length} `}
              {landedOpen ? "▾" : "▸"}
            </span>
          </button>
          {landedOpen && g.ended.map((r) => <RunCard key={r.id} run={r} host={host} you={you} />)}
        </>
      )}
    </div>
  );
}

function Group({ id, title, runs, host, you }: { id: string; title: string; runs: Run[]; host: RunsHost; you: string | null }) {
  return (
    <section className="ed-runs-group" data-testid={`runs-group-${id}`} aria-label={title}>
      <div className="v-gh">{runs.length > 0 ? `${title} · ${runs.length}` : title}</div>
      {runs.map((r) => (
        <RunCard key={r.id} run={r} host={host} you={you} />
      ))}
    </section>
  );
}

/** The mark at the head of a card: the spark ring while it works, else a state disc whose glyph carries the state. */
export function Mark({ run }: { run: Run }) {
  if (run.needs)
    return (
      <span className="v-ic v-ic--need" aria-hidden="true">
        !
      </span>
    );
  switch (run.state) {
    case "running":
    case "landing":
      return <span className="v-ring" aria-hidden="true" />;
    case "queued":
    case "waiting":
      return <span className="v-ring v-ring--q" aria-hidden="true" />;
    case "landed":
      return (
        <span className="v-ic v-ic--ok" aria-hidden="true">
          ✓
        </span>
      );
    case "conflict":
      return (
        <span className="v-ic v-ic--warn" aria-hidden="true">
          ≠
        </span>
      );
    case "failed":
      return (
        <span className="v-ic v-ic--danger" aria-hidden="true">
          !
        </span>
      );
    case "stopped":
      return (
        <span className="v-ic v-ic--stop" aria-hidden="true">
          ■
        </span>
      );
  }
}

const DRAG_TYPE = "application/x-inspa-run";

/** Open run `id`: in the host's own place when it has one, else in the editor's run inspector (RN-3, C05). */
export function openRun(host: RunsHost, id: string): void {
  if (host.commands.open) host.commands.open(id);
  else host.store.getState().inspect(id);
}

/**
 * RN-5 the approval card: "Step 3 changes behaviour", the held change in a sentence, the rule that held it, and Allow
 * step 3 · See the change · Skip it. The Behaviour change flag rides with it (CM-9 moved onto the run card, E10).
 */
export function ApprovalCard({ run, commands, you }: { run: Run; commands: RunsCommands; you: string | null }) {
  const a = run.needs!;
  const [shown, setShown] = useState(false);
  const summary = approvalSummary(a);
  // A draft file's card asks in plain words and names no step or file (SY-3, E11 RN-5 Simple).
  const simple = useView((s) => s.depth === "simple");
  const meta = runMeta(run, you, simple);
  const title = approvalTitle(a, simple);
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-approval" data-run={run.id} role="group" aria-label={title}>
      <div className="t">
        <span className="v-ic v-ic--need" aria-hidden="true">
          !
        </span>
        <span className="ed-approval-title">{title}</span>
        {a.reasons.includes("behaviour") && (
          <span className="tag" data-testid="run-behaviour-flag">
            Behaviour change
          </span>
        )}
      </div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
        {meta && <span className="ed-approval-meta"> · {meta}</span>}
      </div>
      {/* The agent's own sentence can name files, so a draft file's card keeps it behind See the change (SY-3). */}
      {summary && !simple && <div>{summary}</div>}
      <div>{approvalRule(a)}</div>
      {shown && (
        <ul className="ed-approval-files" data-testid="run-approval-files" aria-label="What would change">
          {/* A draft file names no file (SY-3): See the change says what changes, not where. */}
          {(simple ? [approvalSummary(a) ?? "The change is ready to look at on the canvas."] : a.files?.length ? a.files : ["No file list was sent"]).map(
            (f) => (
              <li key={f} className="e">
                {f}
              </li>
            ),
          )}
          {a.dependencies?.map((d) => (
            <li key={`dep:${d}`} className="e">
              Adds {d}
            </li>
          ))}
        </ul>
      )}
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-approval-error">
          {run.needsError}
        </div>
      )}
      <div className="a">
        <button type="button" className="v-act v-act--primary" data-testid="run-allow" disabled={!commands.approve} onClick={() => commands.approve?.(run.id)}>
          {allowLabel(a, simple)}
        </button>
        <button type="button" className="v-act" data-testid="run-see-change" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? "Hide the change" : "See the change"}
        </button>
        <button type="button" className="v-act" data-testid="run-skip" disabled={!commands.skip} onClick={() => commands.skip?.(run.id)}>
          Skip it
        </button>
      </div>
    </div>
  );
}

/**
 * RN-10 the failure card: what didn't land, the error in mono, where the session is now, and Fix it (a new run with
 * the error attached) · Retry from last good step · Undo the step (only when the run changed files before it
 * stopped) · See error. On a draft file the host tries one fix first; the card then says so (`triedFix`).
 */
export function FailureCard({ run, commands, you }: { run: Run; commands: RunsCommands; you: string | null }) {
  const [shown, setShown] = useState(false);
  const simple = useView((s) => s.depth === "simple");
  const meta = runMeta(run, you, simple);
  const line = errorLine(run.error);
  const whole = (run.error ?? "").trim();
  const again = canResend(commands, run.id);
  return (
    <div className="v-card v-card--fail ed-failure" data-testid="run-failure" data-run={run.id} data-state="failed" role="group" aria-label={failureTitle(run)}>
      <div className="t">
        <span className="v-ic v-ic--danger" aria-hidden="true">
          !
        </span>
        <span className="ed-approval-title">{failureTitle(run)}</span>
      </div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
        {meta && <span className="ed-approval-meta"> · {meta}</span>}
      </div>
      {/* A draft file's card is plain sentences, no error text unless asked (E04 FR-8 Simple): See error shows it. */}
      {line && !simple && (
        <div className="e" data-testid="run-failure-error">
          {line}
        </div>
      )}
      {run.hint && <div data-testid="run-failure-hint">{run.hint}</div>}
      {triedFixLine(run) && <div data-testid="run-failure-tried">{triedFixLine(run)}</div>}
      <div data-testid="run-failure-where">{failureWhere(run, simple)}</div>
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-failure-undo-error">
          {run.needsError}
        </div>
      )}
      {shown && (
        <pre className="e ed-failure-whole" data-testid="run-failure-whole">
          {whole}
        </pre>
      )}
      <div className="a">
        {again && (
          <button type="button" className="v-act v-act--primary" data-testid="run-fix" disabled={!commands.fix} onClick={() => commands.fix?.(run.id)}>
            Fix it
          </button>
        )}
        {again && (
          <button type="button" className="v-act" data-testid="run-retry" disabled={!commands.retry} onClick={() => commands.retry?.(run.id)}>
            Retry from last good step
          </button>
        )}
        {(run.held || !!run.left?.length) && (
          <button type="button" className="v-act" data-testid="run-undo-step" disabled={!commands.undo} onClick={() => commands.undo?.(run.id)}>
            Undo the step
          </button>
        )}
        {(simple ? !!whole : whole !== line) && (
          <button type="button" className="v-act v-act--ghost" data-testid="run-see-error" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? "Hide error" : "See error"}
          </button>
        )}
      </div>
    </div>
  );
}

/** RN-8 the options card: the options beside the original, a Pick on each. The rest stay as rejected drafts. */
function OptionsCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const o = run.options!;
  const simple = useView((s) => s.depth === "simple");
  const [mix, setMix] = useState<string[]>([]);
  const [why, setWhy] = useState("");
  // Only options still on the card count (a Mix replaces the set with the combined option added).
  const mixed = mix.filter((id) => o.items.some((i) => i.id === id && !i.failed));
  const view = useViewApi();
  const doc = useDocApi();
  // Look: fly to the option (full size); Side by side: fly to it and the original together (Compare).
  const look = (frameId: string, withOriginal: boolean) => {
    const frames = doc.getState().frames;
    // Compare: the original under a slider inside the option's frame (RN-8); Look: just the option.
    const orig0 = withOriginal ? frames.find((x) => x.route === frames.find((y) => y.id === frameId)?.route && !x.id.startsWith("option-")) : undefined;
    if (orig0) openCompare({ frameId, other: { frameId: orig0.id } });
    else closeCompare();
    const f = frames.find((x) => x.id === frameId);
    if (!f) return;
    const box = f;
    const w = window.innerWidth;
    const h = window.innerHeight;
    view.getState().select(f.id);
    createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, box, w, h, null));
  };
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-options" data-run={run.id} role="group" aria-label="Options">
      <div className="t">{o.picked ? `Picked ${o.items.find((i) => i.id === o.picked)?.letter ?? ""}` : `${o.items.length} options beside the original`}</div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
      </div>
      {o.items.map((i) => (
        <div key={i.id} className="e" data-testid="run-option" data-option={i.id}>
          <b>{i.letter}</b> {i.failed ? `Didn't finish: ${i.failed}` : (i.headline ?? "Ready")}
          {i.findings ? ` · ${i.findings} off-system` : ""}
          {i.metrics && (
            <span className="ed-opt-metrics" data-testid="run-option-metrics">
              {i.metrics.onSystem !== undefined ? ` · ${Math.round(i.metrics.onSystem * 100)}% on-system` : ""}
              {/* RN-13: on-system, contrast and the bundle change show on every option, zero included (E15). */}
              {i.metrics.contrastIssues !== undefined ? ` · contrast ${i.metrics.contrastIssues} ${i.metrics.contrastIssues === 1 ? "issue" : "issues"}` : ""}
              {i.metrics.a11yFindings ? ` · ${i.metrics.a11yFindings} accessibility` : ""}
              {i.metrics.bundleDeltaBytes !== undefined
                ? ` · ${i.metrics.bundleDeltaBytes < 0 ? "-" : "+"}${(Math.abs(i.metrics.bundleDeltaBytes) / 1024).toFixed(1)} KB`
                : ""}
            </span>
          )}
          {!i.failed && (
            <>
              {" "}
              <button type="button" className="v-act" data-testid="run-option-look" onClick={() => look(i.frameId, false)}>
                Look
              </button>
              <button type="button" className="v-act" data-testid="run-option-compare" onClick={() => look(i.frameId, true)}>
                Compare
              </button>
            </>
          )}
          {o.picked && o.picked !== i.id ? " · Rejected" : ""}
          {!o.picked && !i.failed && commands.combine && (
            <label>
              <input
                type="checkbox"
                data-testid="run-option-mix"
                checked={mix.includes(i.id)}
                onChange={() => setMix((m) => (m.includes(i.id) ? m.filter((x) => x !== i.id) : [...m, i.id]))}
              />{" "}
              Mix
            </label>
          )}
          {!o.picked && !i.failed && (
            <button
              type="button"
              className="v-act"
              data-testid="run-pick"
              disabled={!commands.pick || o.busy}
              onClick={() => commands.pick?.(run.id, i.id, why)}
              aria-label={simple ? `Pick this one, option ${i.letter}` : undefined}
            >
              {/* A draft file's options say "Pick this one" (SY-3, E11 RN-8 Simple). */}
              {simple ? "Pick this one" : `Pick ${i.letter}`}
            </button>
          )}
        </div>
      ))}
      {/* RN-8 Mix: the ticked options' changes as one more option, which is then picked as one step. */}
      {!o.picked && commands.combine && mixed.length >= 2 && (
        <button
          type="button"
          className="v-act"
          data-testid="run-option-mix-go"
          disabled={o.busy}
          onClick={() => {
            commands.combine?.(run.id, mixed);
            setMix([]);
          }}
        >
          Mix{" "}
          {o.items
            .filter((i) => mixed.includes(i.id))
            .map((i) => i.letter)
            .join(" + ")}
        </button>
      )}
      {!o.picked && commands.pick && (
        <label className="e">
          Why (optional)
          <input data-testid="run-vote-reason" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why this one" />
        </label>
      )}
      {o.criteria?.length ? <div className="e">Judged on: {o.criteria.join(", ")}</div> : null}
      {o.error && (
        <div className="e ed-run-error" role="alert">
          {o.error}
        </div>
      )}
    </div>
  );
}

/** Plan first: the agent's plan before it edits. Change the steps, answer what it asks, then Run plan. */
function PlanCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const plan = run.plan!;
  const [steps, setSteps] = useState<string[]>(() => [...plan.steps]);
  const [answers, setAnswers] = useState<string[]>(() => plan.questions.map(() => ""));
  const kept = steps.map((x) => x.trim()).filter(Boolean);
  const answered = plan.questions.map((question, i) => ({ question, answer: (answers[i] ?? "").trim() })).filter((a) => a.answer);
  const touches = [...plan.files, ...plan.components, ...plan.tokens];
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-plan" data-run={run.id} role="group" aria-label="Plan">
      <div className="t">Plan, nothing has been edited yet</div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
      </div>
      {steps.map((x, i) => (
        <div key={i} className="e">
          <input
            aria-label={`Plan step ${i + 1}`}
            data-testid="run-plan-step"
            value={x}
            onChange={(e) => setSteps((all) => all.map((v, k) => (k === i ? e.target.value : v)))}
          />
          <button
            type="button"
            className="v-act"
            aria-label={`Remove step ${i + 1}`}
            disabled={steps.length <= 1}
            onClick={() => setSteps((all) => all.filter((_, k) => k !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <div className="a">
        <button type="button" className="v-act" onClick={() => setSteps((all) => [...all, ""])}>
          + Add a step
        </button>
      </div>
      {touches.length > 0 && <div className="e">Touches {touches.join(", ")}</div>}
      {plan.questions.map((q, i) => (
        <label key={i} className="e">
          {q}
          <input
            aria-label={`Answer: ${q}`}
            placeholder="Your answer (optional)"
            value={answers[i] ?? ""}
            onChange={(e) => setAnswers((all) => all.map((v, k) => (k === i ? e.target.value : v)))}
          />
        </label>
      ))}
      <div className="a">
        <button
          type="button"
          className="v-act v-act--primary"
          data-testid="run-plan-run"
          disabled={!kept.length || !commands.runPlan}
          onClick={() =>
            commands.runPlan?.(run.id, {
              steps: kept,
              ...(answered.length ? { answers: answered } : {}),
            })
          }
        >
          Run plan
        </button>
        <button type="button" className="v-act" data-testid="run-plan-cancel" disabled={!commands.cancel} onClick={() => commands.cancel?.(run.id)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * RN-6 the question card: who asks ("Claude Code asks", E11), what the agent asked, quick answers as buttons and a
 * field. The run waits. In the tray under Needs you, and pinned next to what the run holds (Pins.tsx).
 */
export function QuestionCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const q = run.question!;
  const [text, setText] = useState("");
  const send = (a: string) => a.trim() && commands.answer?.(run.id, q.id, a.trim());
  const asks = `${run.agent ?? "The agent"} asks`;
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-question" data-run={run.id} role="group" aria-label={asks}>
      <div className="t">
        <span className="v-ic v-ic--need" aria-hidden="true">
          ?
        </span>
        {asks}
      </div>
      {/* The question reads first, in body text; the prompt it came from is the muted line under it. */}
      <div className="ed-approval-prompt" data-testid="run-question-text">
        {q.text}
      </div>
      <div className="e" title={run.prompt}>
        {run.prompt}
      </div>
      <div className="a">
        {q.quickAnswers?.map((a) => (
          <button key={a} type="button" className="v-act" data-testid="run-quick-answer" disabled={!commands.answer} onClick={() => send(a)}>
            {a}
          </button>
        ))}
      </div>
      <div className="e">
        <input
          aria-label="Your answer"
          data-testid="run-answer"
          value={text}
          placeholder="Type an answer"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send(text);
          }}
        />
        <button
          type="button"
          className="v-act v-act--primary"
          data-testid="run-answer-send"
          disabled={!commands.answer || !text.trim()}
          onClick={() => send(text)}
        >
          Answer
        </button>
      </div>
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-question-error">
          {run.needsError}
        </div>
      )}
    </div>
  );
}

/** RN-7 the clash card: both versions side by side, never a silent overwrite. No git words. */
function ClashCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const m = run.merge!;
  const pick = (c: "keep-ours" | "keep-theirs" | "combine" | "send-back") => commands.resolve?.(run.id, c);
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-clash" data-run={run.id} role="group" aria-label="Clash">
      <div className="t">Two changes clashed. Pick one.</div>
      <div className="ed-approval-prompt">{m.element}</div>
      <div className="e">
        <b>{m.ours.who}</b>
        <pre>{m.ours.source}</pre>
      </div>
      <div className="e">
        <b>{m.theirs.who}</b>
        <pre>{m.theirs.source}</pre>
      </div>
      <div className="a">
        <button type="button" className="v-act v-act--primary" data-testid="run-keep-ours" disabled={!commands.resolve} onClick={() => pick("keep-ours")}>
          Keep {m.ours.who}
        </button>
        <button type="button" className="v-act" data-testid="run-keep-theirs" disabled={!commands.resolve} onClick={() => pick("keep-theirs")}>
          Keep {m.theirs.who}
        </button>
        <button type="button" className="v-act" data-testid="run-combine-clash" disabled={!commands.resolve} onClick={() => pick("combine")}>
          Combine
        </button>
      </div>
    </div>
  );
}

/** A step that did not land (failed, stopped, a clash) can be cleared from the list with its ×. */
function RunCard({ run, host, you }: { run: Run; host: RunsHost; you: string | null }) {
  const card = <RunCardBody run={run} host={host} you={you} />;
  if (run.state !== "failed" && run.state !== "stopped" && run.state !== "conflict") return card;
  return (
    <div className="ed-run-dismissable">
      {card}
      <button
        type="button"
        className="v-ib ed-run-x"
        aria-label="Dismiss"
        title="Dismiss"
        data-testid="run-dismiss"
        onClick={() => host.store.getState().remove(run.id)}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}

function RunCardBody({ run, host, you }: { run: Run; host: RunsHost; you: string | null }) {
  if (run.question) return <QuestionCard run={run} commands={host.commands} />;
  if (run.merge && run.state === "conflict") return <ClashCard run={run} commands={host.commands} />;
  if (run.plan) return <PlanCard run={run} commands={host.commands} />;
  if (run.options) return <OptionsCard run={run} commands={host.commands} />;
  if (run.needs?.kind === "approval") return <ApprovalCard run={run} commands={host.commands} you={you} />;
  if (run.state === "failed") return <FailureCard run={run} commands={host.commands} you={you} />;
  return <PlainRunCard run={run} host={host} you={you} />;
}

function PlainRunCard({ run, host, you }: { run: Run; host: RunsHost; you: string | null }) {
  const { store, commands } = host;
  const [errorShown, setErrorShown] = useState(false);
  const [feed, setFeed] = useState(false);
  // RN-3: Edit (a queued run's prompt) or Follow up (a new run on what this one changed) opens a line on the card.
  const [line, setLine] = useState<"edit" | "follow" | null>(null);
  const card = useRef<HTMLDivElement>(null);
  // The line closes and focus goes back to the button that opened it.
  const closeLine = (from: "edit" | "follow") => {
    setLine(null);
    requestAnimationFrame(() => card.current?.querySelector<HTMLElement>(`[data-testid="${from === "edit" ? "run-edit" : "run-follow-up"}"]`)?.focus());
  };
  const shipCode = useView((s) => s.shipCode);
  // A draft file's card: no file, step, cost or place in the queue, and no drag (SY-3, E11 RN-3 Simple).
  const simple = useView((s) => s.depth === "simple");
  const queued = run.state === "queued";
  const position = useStore(store, (s) => s.runs.filter((r) => r.state === "queued").findIndex((r) => r.id === run.id) + 1);
  const cost = simple ? null : runCost(run);
  const meta = runMeta(run, you, simple);
  const dim = queued || run.state === "stopped" || run.state === "waiting";

  const drag =
    queued && !simple
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData(DRAG_TYPE, run.id);
            e.dataTransfer.effectAllowed = "move";
          },
          onDragOver: (e: DragEvent) => {
            if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
          },
          onDrop: (e: DragEvent) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            if (!id) return;
            e.preventDefault();
            store.getState().reorder(id, run.id);
          },
        }
      : {};

  return (
    <div
      className={`v-run${run.needs ? " v-run--need" : ""}${dim ? " v-run--dim" : ""}`}
      ref={card}
      data-testid="run-card"
      data-run={run.id}
      data-state={run.state}
      {...drag}
    >
      <div className="h">
        <Mark run={run} />
        {/* RN-3: click opens the run inspector on the run (C05). */}
        <b title={run.prompt}>
          <button type="button" className="ed-run-open" data-testid="run-open" aria-label={`Open the run: ${run.prompt}`} onClick={() => openRun(host, run.id)}>
            {run.prompt}
          </button>
        </b>
        {queued && !simple && <span className="tag">#{position}</span>}
        {run.state === "waiting" && <span className="tag">Waiting</span>}
        {/* CM-9: landed flagged (Auto), or allowed; a held step shows the flag on its approval card. */}
        {run.behaviour && (
          <span className="tag" data-testid="run-behaviour-flag">
            Behaviour change
          </span>
        )}
        {!queued && run.state !== "waiting" && cost && <span className="v-cost">{cost}</span>}
        {run.check && <Score run={run} simple={simple} />}
      </div>
      <div className="s">
        <span className="ed-run-word">{run.needs ? "Needs you" : STATE_WORD[run.state]}</span>
        {meta && ` · ${meta}`}
      </div>
      {run.state === "stopped" && <div className="s">Its steps are kept.</div>}
      {run.state === "waiting" && <div className="s">Another run holds what it needs.</div>}
      {run.state === "landed" && run.needsError && (
        <div className="s ed-run-error" role="alert">
          {run.needsError}
        </div>
      )}
      {errorShown && run.error && <div className="s ed-run-error">{run.error}</div>}
      {run.context?.length ? (
        <div className="s e" data-testid="run-context" title={run.context.join(", ")}>
          Used context: {run.context.slice(0, 3).join(", ")}
          {run.context.length > 3 ? ` +${run.context.length - 3}` : ""}
        </div>
      ) : null}
      {run.check && !simple && <CheckPass run={run} />}
      {!simple && (run.log?.length || run.changed?.length) ? (
        <div className="s">
          <button type="button" className="v-act" data-testid="run-activity-toggle" aria-expanded={feed} onClick={() => setFeed(!feed)}>
            {feed ? "Hide the steps" : "Show the steps"}
          </button>
          {feed && (
            <div data-testid="run-activity">
              <ol className="ed-approval-files" aria-label="What the agent did">
                {(run.log ?? []).map((l, i) => (
                  <li key={i} className="e">
                    {l}
                  </li>
                ))}
              </ol>
              {run.changed?.length ? <div className="e">Changed {run.changed.join(", ")}</div> : null}
              {run.leash ? <div className="e">{run.leash}</div> : null}
              {shipCode && (
                <pre className="e" data-testid="run-terminal" aria-label="Terminal">
                  {(run.log ?? []).join("\n")}
                </pre>
              )}
            </div>
          )}
        </div>
      ) : null}
      {line === "edit" && queued && (
        <PromptLine
          label="Edit the prompt"
          initial={run.prompt}
          action="Save"
          testid="run-edit-line"
          onDone={(text) => {
            if (text !== null) store.getState().rename(run.id, text);
            closeLine("edit");
          }}
        />
      )}
      {line === "follow" && run.state === "landed" && commands.followUp && (
        <PromptLine
          label="Follow up"
          initial=""
          placeholder="tighter"
          action="Send"
          testid="run-follow-line"
          onDone={(text) => {
            if (text !== null) commands.followUp!(run.id, text);
            closeLine("follow");
          }}
        />
      )}
      <Actions
        run={run}
        commands={commands}
        onError={() => setErrorShown(!errorShown)}
        errorShown={errorShown}
        simple={simple}
        line={line}
        onLine={(l) => setLine(line === l ? null : l)}
      />
    </div>
  );
}

/**
 * RN-3's one-line prompt on a card: Edit a queued run's prompt, or Follow up a landed one ("tighter"). ↵ sends, Esc
 * leaves it as it was; an empty line sends nothing.
 */
function PromptLine({
  label,
  initial,
  placeholder,
  action,
  testid,
  onDone,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  action: string;
  testid: string;
  onDone: (text: string | null) => void;
}) {
  const [text, setText] = useState(initial);
  const send = () => onDone(text.trim() ? text.trim() : null);
  return (
    <form
      className="e ed-run-line"
      data-testid={testid}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input
        aria-label={label}
        value={text}
        placeholder={placeholder}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onDone(null);
        }}
      />
      <button type="submit" className="v-act v-act--primary" disabled={!text.trim()}>
        {action}
      </button>
    </form>
  );
}

/**
 * RN-12: the run's on-system score, in the miss colours under 100% or when it landed still failing. "Needs a look"
 * with no number only when the step changed no values to score (draft files' wording is a later part, SY-3).
 */
function Score({ run, simple }: { run: Run; simple: boolean }) {
  const check = run.check!;
  // A draft file's run says "Checked" or "Needs a look", no score (SY-3, E15).
  if (simple)
    return (
      <span className={`v-score${check.marked ? " v-score--miss" : ""}`} data-testid="run-score">
        {checkWord(check)}
      </span>
    );
  const score = scoreText(check.result.score);
  const miss = check.marked || scoreMiss(check.result.score);
  if (!score)
    return check.marked ? (
      <span className="v-score v-score--miss" data-testid="run-score">
        {checkWord(check)}
      </span>
    ) : null;
  return (
    <span className={`v-score${miss ? " v-score--miss" : ""}`} data-testid="run-score" title={checkWord(check)}>
      On-system <span className="n">{score.slice("On-system ".length)}</span>
    </span>
  );
}

/** RN-11: Edited → Check → Retry 1 → Check, folded under the card's line until asked for. */
function CheckPass({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  const check = run.check!;
  const rows = checkRows(check, run.file);
  return (
    <>
      <button type="button" className="v-act v-act--ghost ed-run-checks" aria-expanded={open} data-testid="run-checks-toggle" onClick={() => setOpen(!open)}>
        Check pass{check.retried ? " · 1 retry" : ""} {open ? "▾" : "▸"}
      </button>
      {open && <CheckRows rows={rows} />}
    </>
  );
}

/** RN-11's rows (Edited → Check → Retry 1 → Check), on the card and in the run inspector. */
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

function Actions({
  run,
  commands,
  onError,
  errorShown,
  simple,
  line,
  onLine,
}: {
  run: Run;
  commands: RunsCommands;
  onError: () => void;
  errorShown: boolean;
  simple: boolean;
  line: "edit" | "follow" | null;
  onLine: (line: "edit" | "follow") => void;
}) {
  const view = useViewApi();
  const act = (label: string, fn: (() => void) | undefined, primary = false, testid?: string, expanded?: boolean) => (
    <button type="button" className={`v-act${primary ? " v-act--primary" : ""}`} disabled={!fn} onClick={fn} data-testid={testid} aria-expanded={expanded}>
      {label}
    </button>
  );
  switch (run.state) {
    case "queued":
      return (
        <div className="a">
          {!simple && (
            <span className="ed-run-grip" aria-hidden="true">
              ⋮⋮
            </span>
          )}
          {/* A draft file's tray has no queue controls (SY-3). */}
          {!simple && act("Edit", () => onLine("edit"), false, "run-edit", line === "edit")}
          {act("Cancel", commands.cancel && (() => commands.cancel!(run.id)), false, "run-cancel")}
        </div>
      );
    case "running":
    case "waiting":
    case "landing":
      return <div className="a">{act("Stop", commands.stop && (() => commands.stop!([run.id])), false, "run-stop")}</div>;
    case "landed":
      // C11: See changes opens History and changes on the turn this run landed as.
      return (
        <div className="a">
          {run.stepN !== undefined && act("See changes", () => view.getState().openHistory(run.stepN), true, "run-see-changes")}
          {act("Undo", commands.undo && (() => commands.undo!(run.id)), false, "run-undo")}
          {commands.followUp && canResend(commands, run.id) && act("Follow up", () => onLine("follow"), false, "run-follow-up", line === "follow")}
        </div>
      );
    case "failed":
      return (
        <div className="a">
          {act("Retry from last step", commands.retry && (() => commands.retry!(run.id)), true, "run-retry")}
          {run.error && act(errorShown ? "Hide error" : "See error", onError, false, "run-see-error")}
        </div>
      );
    case "stopped":
      if (!canResend(commands, run.id)) return null;
      return <div className="a">{act("Resume", commands.resume && (() => commands.resume!(run.id)), true, "run-resume")}</div>;
    default:
      return null;
  }
}

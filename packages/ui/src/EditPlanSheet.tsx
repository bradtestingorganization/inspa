/**
 * Plan first (#736): the agent's plan for a broad prompt, before anything is edited.
 * Edit, remove or add steps, answer its questions, pick 1 edit or N options, then **Run**:
 * one edit (one step, one Undo), or the plan run N ways on the board. On the canvas, the screens the plan's files render
 * on show above Run (blast radius, #233), so a shared component's change is seen before it lands.
 */
import { useState, type KeyboardEvent } from "react";
import { PlanBlastRadius } from "./BlastRadiusStrip.js";
import { approvedPlan } from "./planFirst.js";
import type { ApprovedPlan, EditPlanInfo } from "./variantsApi.js";

export interface EditPlanSheetProps {
  prompt: string;
  plan: EditPlanInfo;
  /** Initial run count (the prompt row's 1 edit / N options). */
  n: number;
  /** Most options allowed; 1 hides the choice (e.g. a multi-selection). */
  maxOptions: number;
  busy?: boolean;
  onRun: (plan: ApprovedPlan, n: number) => void;
  onCancel: () => void;
}

/** Enter in a field must not submit the prompt form around the sheet. */
const noSubmit = (e: KeyboardEvent) => {
  if (e.key === "Enter") e.preventDefault();
};

export function EditPlanSheet({ prompt, plan, n: initialN, maxOptions, busy, onRun, onCancel }: EditPlanSheetProps) {
  const [steps, setSteps] = useState<string[]>(() => [...plan.steps]);
  const [answers, setAnswers] = useState<string[]>(() => plan.questions.map(() => ""));
  const [n, setN] = useState(Math.min(Math.max(1, initialN), Math.max(1, maxOptions)));
  const approved = approvedPlan(steps, plan.questions, answers);
  const ready = approved.steps.length > 0 && !busy;
  const touches: Array<[string, string[]]> = [
    ["Files", plan.files],
    ["Components", plan.components],
    ["Tokens", plan.tokens],
  ];

  return (
    <section className="ip-edit-plan" aria-label="Plan" data-testid="edit-plan">
      <p className="ip-plan-intro">
        Plan for <q>{prompt}</q>. Nothing has been edited yet: change the steps, answer the questions, then run it.
      </p>
      <ol className="ip-plan-changes ip-edit-plan-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <span className="ip-edit-plan-n">{i + 1}.</span>
            <input
              className="ip-plan-change"
              aria-label={`Plan step ${i + 1}`}
              value={s}
              onKeyDown={noSubmit}
              onChange={(e) => setSteps((all) => all.map((x, k) => (k === i ? e.target.value : x)))}
              disabled={busy}
            />
            <button
              type="button"
              className="ip-plan-x"
              aria-label={`Remove step ${i + 1}`}
              disabled={busy || steps.length <= 1}
              onClick={() => setSteps((all) => all.filter((_, k) => k !== i))}
            >
              ×
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="ip-plan-add" disabled={busy} onClick={() => setSteps((all) => [...all, ""])}>
        + Add a step
      </button>
      {touches.some(([, v]) => v.length > 0) && (
        <dl className="ip-edit-plan-touches" data-testid="edit-plan-touches">
          {touches
            .filter(([, v]) => v.length > 0)
            .map(([label, v]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {v.map((x) => (
                    <code key={x}>{x}</code>
                  ))}
                </dd>
              </div>
            ))}
        </dl>
      )}
      <PlanBlastRadius files={plan.files} />
      {plan.questions.length > 0 && (
        <div className="ip-edit-plan-questions" data-testid="edit-plan-questions">
          {plan.questions.map((q, i) => (
            <label key={i} className="ip-edit-plan-q">
              <span>{q}</span>
              <input
                className="ip-plan-change"
                aria-label={`Answer: ${q}`}
                placeholder="Your answer (optional)"
                value={answers[i] ?? ""}
                onKeyDown={noSubmit}
                onChange={(e) => setAnswers((all) => all.map((x, k) => (k === i ? e.target.value : x)))}
                disabled={busy}
              />
            </label>
          ))}
        </div>
      )}
      <div className="ip-plan-actions">
        {maxOptions > 1 && (
          <select
            className="ip-options"
            aria-label="Run the plan as"
            value={n}
            onChange={(e) => setN(Number(e.target.value))}
            disabled={busy}
          >
            <option value={1}>1 edit</option>
            {Array.from({ length: maxOptions - 1 }, (_, i) => i + 2).map((k) => (
              <option key={k} value={k}>
                {k} options
              </option>
            ))}
          </select>
        )}
        <span className="ip-plan-spacer" />
        <button type="button" className="ip-plan-cancel" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="ip-submit" data-testid="edit-plan-run" disabled={!ready} onClick={() => onRun(approved, n)}>
          {n > 1 ? `Run ${n} ways` : "Run plan"}
        </button>
      </div>
    </section>
  );
}

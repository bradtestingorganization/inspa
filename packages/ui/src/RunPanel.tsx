/**
 * The right panel's Run tab (#147, master doc › Canvas screens › C05 Agent, the "Agent run" pane): the detail of the
 * running edit in one place: its Plan (steps done / now / next), its Leash (scope, locks, house rules, ask first, all
 * read-only here), the Agent it runs on, and what happens When it lands.
 *
 * Presentational only: the caller (App) passes the run and the agent controls. `runTabOnSend` / `runTabOnLand` are the
 * tab rules: a prompt sent from the omnibar opens Run, and the landed run goes back to Design unless the designer
 * picked another tab meanwhile.
 */
import type { AgentScope } from "./api.js";
import { useDepthFlags } from "./modes/index.js";
import type { RightTab } from "./shell/RightPanel.js";

export interface RunPlan {
  /** The plan's steps, in order. */
  steps: readonly string[];
  /** How many steps are done; the step at this index is the one running now (== steps.length: all done). */
  done: number;
}

export interface RunInfo {
  /** "running" while the agent works; "landed" just after it finished (the tab still shows until the panel moves on). */
  state: "running" | "landed";
  /** The run's plan, when it has one (Plan first, #736). */
  plan?: RunPlan | null;
  /** What the agent is doing now ("Reading InvoiceTable.tsx"): shown instead of a plan when the run has none. */
  progress?: string | null;
}

export interface RunLeash {
  scope: AgentScope;
  /** What the scope applies to, as a chip ("InvoiceTable"); null when nothing is selected. */
  target?: string | null;
  /** Locked elements, as lock keys (`file:line`). */
  locks: readonly string[];
  /** How many house rules there are. */
  rules: number;
  askFirst: boolean;
}

export interface RunPanelProps {
  run: RunInfo;
  /** The agent controls; null when the server has none (no Leash section). */
  leash: RunLeash | null;
  /** The provider's name from settings ("Claude", "Fake agent"). */
  agent: string;
  /** Show file paths (Pro); Simple shows names only. Defaults to the depth setting. */
  filePaths?: boolean;
}

const SCOPE_LABEL: Record<AgentScope, string> = { element: "This element only", component: "Its component", screen: "The whole screen" };

/** `src/billing/InvoiceTable.tsx:42` → `InvoiceTable`: the plain name of a locked element's file. */
export function lockName(key: string): string {
  const file = key.replace(/:\d+(?::\d+)?$/, "");
  const base = file.slice(file.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || key;
}

/** The step label: "Step 2 of 5", or "All 5 steps done". */
export function stepCount(plan: RunPlan): string {
  const n = plan.steps.length;
  return plan.done >= n ? `All ${n} steps done` : `Step ${plan.done + 1} of ${n}`;
}

/** A prompt was sent from the omnibar: open Run. Direct edits don't call this. */
export function runTabOnSend(): RightTab {
  return "run";
}

/** The run landed: back to Design if Run is still the open tab; a tab the designer picked meanwhile stays. */
export function runTabOnLand(current: RightTab): RightTab {
  return current === "run" ? "inspector" : current;
}

export function RunPanel({ run, leash, agent, filePaths: forced }: RunPanelProps) {
  const depth = useDepthFlags();
  const filePaths = forced ?? depth.filePaths;
  const plan = run.plan && run.plan.steps.length ? run.plan : null;
  return (
    <div className="ip-run-panel" data-testid="run-panel" data-state={run.state}>
      <section className="ip-review-head" aria-label="Plan" data-testid="run-plan">
        <strong>Plan</strong>
        {plan ? (
          <>
            <span data-testid="run-step-count">{stepCount(plan)}</span>
            <ol className="ip-run-steps">
              {plan.steps.map((s, i) => {
                const status = i < plan.done ? "done" : i === plan.done && run.state === "running" ? "now" : "next";
                return (
                  <li key={i} data-status={status} data-testid="run-step" aria-current={status === "now" ? "step" : undefined}>
                    <span aria-hidden="true">{status === "done" ? "✓" : status === "now" ? "●" : "○"}</span> {s}
                    {status === "now" && <span className="ip-sr-only"> (now)</span>}
                  </li>
                );
              })}
            </ol>
          </>
        ) : (
          <span data-testid="run-progress">{run.progress || (run.state === "landed" ? "Done." : "Your agent is editing the code…")}</span>
        )}
      </section>

      {leash && (
        <section className="ip-review-head" aria-label="Leash" data-testid="run-leash">
          <strong>Leash</strong>
          <dl className="ip-run-leash">
            <dt>Scope</dt>
            <dd data-testid="run-scope">
              {SCOPE_LABEL[leash.scope]}
              {leash.target && (
                <>
                  {" "}
                  <span className="ip-chip" data-testid="run-scope-target">
                    {leash.target}
                  </span>
                </>
              )}
            </dd>
            <dt>Locked</dt>
            <dd data-testid="run-locks">
              {leash.locks.length
                ? leash.locks.map((k, i) => (
                    <span key={k} data-testid="run-lock">
                      {i ? ", " : ""}
                      {lockName(k)}
                      {filePaths && <code className="ip-run-path"> {k}</code>}
                    </span>
                  ))
                : "Nothing"}
            </dd>
            <dt>Rules</dt>
            <dd data-testid="run-rules">{leash.rules ? `${leash.rules} house rule${leash.rules === 1 ? "" : "s"}${filePaths ? " in .inspa/rules.md" : ""}` : "No house rules"}</dd>
            <dt>Ask first</dt>
            <dd data-testid="run-ask-first">{leash.askFirst ? "On: each change waits for Keep or Discard" : "Off"}</dd>
          </dl>
          <span className="ip-run-where">Set these in the agent menu by the omnibar (the lock button).</span>
        </section>
      )}

      <section className="ip-review-head" aria-label="Agent" data-testid="run-agent">
        <strong>Agent</strong>
        <span data-testid="run-agent-name">{agent}</span>
        <span>Runs on your own Claude account. inspa has no model of its own.</span>
      </section>

      <section className="ip-review-head" aria-label="When it lands" data-testid="run-lands">
        <strong>When it lands</strong>
        <span>The change appears in Changes as one step you can undo, compare or drop. Ask for ×3 to get options instead.</span>
      </section>
    </div>
  );
}

/**
 * The right panel's Run tab (#147, master doc › Canvas screens › C05 Agent, the "Agent run" pane): the detail of the
 * running edit in one place: its Plan (steps done / now / next), its Leash (scope, locks, house rules, ask first, all
 * read-only here, with links to where each is set when the caller passes them), the Agent it runs on, and what happens
 * When it lands.
 *
 * Presentational only: the caller (App) passes the run and the agent controls. `runTabOnSend` / `runTabOnLand` are the
 * tab rules: a prompt sent from the omnibar opens Run, and the landed run goes back to Design unless the designer
 * picked another tab meanwhile.
 */
import type { AgentScope } from "./api.js";
import { SCOPES } from "./app/useControls.js";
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

/** A locked element: its name from the element tree or the selection ("PageHeader"), and its lock key (`file:line`). */
export interface RunLock {
  /** The element's name; when unknown, the panel falls back to the file's name (`lockName`). */
  name?: string | null;
  key: string;
}

export interface RunLeash {
  scope: AgentScope;
  /** What the scope applies to, as a chip ("InvoiceTable"); null when nothing is selected. */
  target?: string | null;
  /** The locked elements. */
  locks: readonly RunLock[];
  /** The house rules themselves, one per line (`ruleLines(rulesText)`); empty = none. */
  rules: readonly string[];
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
  /** Opens the agent menu by the omnibar, where Scope, Locked and Ask first are set; omitted = no link. */
  onOpenControls?: () => void;
  /** Opens the House rules dialog, where Rules are set; omitted = no link. */
  onOpenRules?: () => void;
}

/** How long the Rules line may get before it is cut with "…" (the full text stays in its title). */
export const RULES_LINE_MAX = 60;

/** `.inspa/rules.md` text → its rules, one per line, without list markers ("- Tokens only" → "Tokens only"). */
export function ruleLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim())
    .filter((l) => l && !/^#{1,6}(?:\s|$)/.test(l)); // a markdown heading, not a rule like "#fff never"
}

/** The house rules on one line: "Tokens only · no new deps", cut with "…" past `max` characters. */
export function rulesLine(rules: readonly string[], max = RULES_LINE_MAX): string {
  const line = rules.join(" · ");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** `src/billing/InvoiceTable.tsx:42` → `InvoiceTable`: the plain name of a locked element's file. */
export function lockName(key: string): string {
  const file = key.replace(/:\d+(?::\d+)?$/, "");
  const base = file.slice(file.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "") || key;
}

/** The step label, lowercase as on the board: "step 2 of 5", or "all 5 steps done". */
export function stepCount(plan: RunPlan): string {
  const n = plan.steps.length;
  return plan.done >= n ? `all ${n} steps done` : `step ${plan.done + 1} of ${n}`;
}

/** A prompt was sent from the omnibar: open Run. Direct edits don't call this. */
export function runTabOnSend(): RightTab {
  return "run";
}

/** The run landed: back to Design if Run is still the open tab; a tab the designer picked meanwhile stays. */
export function runTabOnLand(current: RightTab): RightTab {
  return current === "run" ? "inspector" : current;
}

export function RunPanel({ run, leash, agent, filePaths: forced, onOpenControls, onOpenRules }: RunPanelProps) {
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
                    <span aria-hidden="true">{status === "done" ? "✓" : status === "now" ? "●" : i + 1}</span> {s}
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
              {SCOPES.find((s) => s.id === leash.scope)?.label}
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
                ? leash.locks.map((l, i) => (
                    <span key={`${i}:${l.key}`} data-testid="run-lock">
                      {i ? ", " : ""}
                      {l.name || lockName(l.key)}
                      {filePaths && <code className="ip-run-path"> {l.key}</code>}
                    </span>
                  ))
                : "Nothing"}
            </dd>
            <dt>Rules</dt>
            <dd data-testid="run-rules">
              {leash.rules.length ? (
                <span className="ip-run-rules" title={leash.rules.join(" · ")} data-testid="run-rules-line">
                  {rulesLine(leash.rules)}
                </span>
              ) : (
                "No house rules"
              )}
              {filePaths && leash.rules.length > 0 && <code className="ip-run-path"> .inspa/rules.md</code>}
              {onOpenRules && (
                <>
                  {" "}
                  <button type="button" className="ip-run-where" onClick={onOpenRules} data-testid="run-open-rules">
                    Edit house rules
                  </button>
                </>
              )}
            </dd>
            <dt>Ask first</dt>
            <dd data-testid="run-ask-first">{leash.askFirst ? "On: each change waits for Keep or Discard" : "Off"}</dd>
          </dl>
          {onOpenControls && (
            <button type="button" className="ip-run-where" onClick={onOpenControls} data-testid="run-open-controls">
              Change in the agent menu
            </button>
          )}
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

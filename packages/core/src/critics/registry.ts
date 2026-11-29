/**
 * The critic registry (#455): what the check pass (RN-11, #444) calls after every file-writing step.
 * `runCritics(input)` runs each critic, keeps only well-formed findings (stamped with the critic's own id), and
 * counts the blocking ones: `report.blocking > 0` is a check failure (the run is sent back once, #444).
 *
 * A critic that throws or returns something malformed is listed with `ok: false` and contributes nothing: a broken
 * critic never blocks a run. Critics loaded from `inspa/extensions/` (SY-8) will join `builtinCritics()` later.
 */

import { CriticFindingSchema, type Critic, type CriticFinding, type CriticInput, type CriticReport, type CriticRun } from "@inspa/protocol";
import { accessibilityCritic } from "./accessibility.js";
import { copyCritic } from "./copy.js";
import { createDesignSystemCritic, type DesignSystemCriticOptions } from "./design-system.js";

/** What the built-in critics may be configured with: the team rules for the design-system critic. */
export type BuiltinCriticsOptions = DesignSystemCriticOptions;

/** The critics inspa ships, in the order their findings are listed. */
export function builtinCritics(options: BuiltinCriticsOptions = {}): Critic[] {
  return [createDesignSystemCritic(options), accessibilityCritic, copyCritic];
}

export interface RunCriticsOptions extends BuiltinCriticsOptions {
  /** The critics to run; default `builtinCritics({ checkRules })`. When given, `checkRules` is not applied to them. */
  critics?: readonly Critic[];
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500) || "failed";
}

/** Run the critics on one step and collect their findings (blocking first, then by file and line). */
export async function runCritics(input: CriticInput, options: RunCriticsOptions = {}): Promise<CriticReport> {
  const critics = options.critics ?? builtinCritics(options.checkRules ? { checkRules: options.checkRules } : {});
  const runs = await Promise.all(
    critics.map(async (critic): Promise<{ run: CriticRun; findings: CriticFinding[] }> => {
      try {
        const raw = await critic.review(input);
        if (!Array.isArray(raw)) return { run: { id: critic.id, ok: false, error: "review did not return a list", findings: 0 }, findings: [] };
        const findings: CriticFinding[] = [];
        let bad = 0;
        for (const f of raw) {
          const parsed = CriticFindingSchema.safeParse({ ...(f as object), critic: critic.id });
          if (parsed.success) findings.push(parsed.data);
          else bad++;
        }
        const run: CriticRun = bad
          ? { id: critic.id, ok: false, error: `${bad} malformed finding${bad === 1 ? "" : "s"} dropped`, findings: findings.length }
          : { id: critic.id, ok: true, findings: findings.length };
        return { run, findings };
      } catch (err) {
        return { run: { id: critic.id, ok: false, error: errorText(err), findings: 0 }, findings: [] };
      }
    }),
  );
  const order = new Map(critics.map((c, i) => [c.id, i]));
  const findings = runs
    .flatMap((r) => r.findings)
    .sort(
      (a, b) =>
        (a.severity === b.severity ? 0 : a.severity === "blocking" ? -1 : 1) ||
        (order.get(a.critic) ?? 0) - (order.get(b.critic) ?? 0) ||
        (a.file ?? "").localeCompare(b.file ?? "") ||
        (a.line ?? 0) - (b.line ?? 0),
    );
  return { findings, blocking: findings.filter((f) => f.severity === "blocking").length, critics: runs.map((r) => r.run) };
}

/** The findings that fail the check. */
export function blockingFindings(report: Pick<CriticReport, "findings">): CriticFinding[] {
  return report.findings.filter((f) => f.severity === "blocking");
}

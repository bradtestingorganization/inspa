/**
 * Design-system critic (#455, master doc › E15 › RN-11 Look, SY-8 Critic): on the lines a step added, raw colours and
 * px / rem values where the project has a token for them (`checkDiff`), and raw elements where the project has a
 * shared component that wraps them (`checkRebuilt`). Values the house rules allow (`inspa/rules.md`) are dropped.
 *
 * Severity: a value with a token equivalent and a rebuilt component are `blocking`; a raw value with no token to use
 * is `advice` (there is nothing to send the agent back for). In drafts (`inspa/drafts/`) off-system values are
 * proposed tokens, so everything there is `advice`.
 */

import type { Critic, CriticFinding, CriticInput } from "@inspa/protocol";
import { checkDiff, type Finding } from "../guardrails/offSystem.js";
import { checkRebuilt } from "../guardrails/rebuilt.js";
import { applyHouseRules } from "../rules.js";
import { isDraftFile } from "./jsx-scan.js";

export const DESIGN_SYSTEM_CRITIC_ID = "design-system";

const WHAT: Record<Finding["kind"], string> = {
  color: "a raw colour",
  spacing: "a raw spacing value",
  "font-size": "an off-scale font size",
  radius: "an off-scale radius",
  "rebuilt-component": "a raw element",
  "client-boundary": "a client-only feature",
};

function message(f: Finding): string {
  if (f.kind === "rebuilt-component") {
    return `${f.value} rebuilds a component the design system has: use ${f.suggestion ?? "the shared component"}.`;
  }
  const fix = f.suggestion ? `: use the token ${f.suggestion}` : "; the project has no token for it";
  return `${f.value} is ${WHAT[f.kind]}${fix}.`;
}

function rule(f: Finding): string {
  return f.kind === "color" ? "raw-color" : f.kind === "rebuilt-component" ? "rebuilt-component" : `raw-${f.kind}`;
}

export function reviewDesignSystem(input: CriticInput): CriticFinding[] {
  const { before, after } = input.diff;
  const project = input.project ?? {};
  const values = checkDiff({ before, after, ...(project.tokens?.length ? { tokens: project.tokens } : {}) });
  const rebuilt = project.components?.length ? checkRebuilt({ before, after, components: project.components }) : [];
  const findings = applyHouseRules([...values, ...rebuilt], project.allow ? { allow: project.allow } : undefined);
  return findings.map(
    (f): CriticFinding => ({
      critic: DESIGN_SYSTEM_CRITIC_ID,
      severity: !isDraftFile(f.file) && (f.kind === "rebuilt-component" || f.suggestion) ? "blocking" : "advice",
      rule: rule(f),
      message: message(f),
      file: f.file,
      line: f.line,
    }),
  );
}

export const designSystemCritic: Critic = {
  id: DESIGN_SYSTEM_CRITIC_ID,
  title: "Design system",
  review: reviewDesignSystem,
};

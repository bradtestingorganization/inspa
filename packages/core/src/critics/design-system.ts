/**
 * Design-system critic (#455, master doc › E15 › RN-11 Look, SY-8 Critic): on the lines a step added, raw colours and
 * px / rem values where the project has a token for them (`checkDiff`), and raw elements where the project has a
 * shared component that wraps them (`checkRebuilt`). Findings then go through the same filter as the other design
 * checks (`edit/run.ts`, `inspa check`): the house rules' allow list (`inspa/rules.md`), the inline
 * `inspa-ignore-next-line` / `inspa-ignore-line` exceptions in the step's files, and the team rules in
 * `inspa.config.json` when the caller passes them (`checkRules`). A value the project allowed never blocks.
 *
 * Severity: a rebuilt component is `blocking`. A raw value is `blocking` only when it has a token equivalent: for
 * spacing an exact match, for a font size or radius the nearest step of the scale, for a colour the suggested token
 * when it is within {@link CLOSE_COLOR_DISTANCE} (RGB distance) of the value. A colour with no close token, and any raw
 * value with no token at all, is `advice`: there is no right token to send the agent back for, and "use the token X"
 * for a far-off colour would tell it to repaint. In drafts (`inspa/drafts/`) off-system values are proposed tokens, so
 * everything there is `advice`. The team rules only silence findings; their warn / error levels do not change severity.
 */

import type { Critic, CriticFinding, CriticInput } from "@inspa/protocol";
import { checkDiff, parseColor, type Finding } from "../guardrails/offSystem.js";
import { checkRebuilt } from "../guardrails/rebuilt.js";
import { applyRules, type LoadedCheckRules } from "../guardrails/rules.js";
import { applyHouseRules } from "../rules.js";
import { isDraftFile } from "./jsx-scan.js";

export const DESIGN_SYSTEM_CRITIC_ID = "design-system";

/**
 * Farthest (Euclidean RGB distance, 0 to about 441) a colour token may be from a raw colour and still count as its
 * equivalent. `#d92d20` to `--color-danger` `#b42318` is about 39; another hue (`#00ff00` to a red) is hundreds away.
 */
export const CLOSE_COLOR_DISTANCE = 64;

export interface DesignSystemCriticOptions {
  /** The team rules (`checkRulesFor(root)`): their `ignore` globs, `"off"` kinds and `allow` values silence findings. */
  checkRules?: LoadedCheckRules;
}

const WHAT: Record<Finding["kind"], string> = {
  color: "a raw colour",
  spacing: "a raw spacing value",
  "font-size": "an off-scale font size",
  radius: "an off-scale radius",
  "rebuilt-component": "a raw element",
  "client-boundary": "a client-only feature",
};

type Rgb = NonNullable<ReturnType<typeof parseColor>>;

function distance(a: Rgb, b: Rgb): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/** A colour finding whose suggested token is close enough to be its equivalent. Unparseable counts as not close (never blocks). */
function closeColor(f: Finding, tokenRgb: ReadonlyMap<string, Rgb>): boolean {
  const value = parseColor(f.value);
  const token = f.suggestion ? tokenRgb.get(f.suggestion) : undefined;
  return !!value && !!token && distance(value, token) <= CLOSE_COLOR_DISTANCE;
}

function message(f: Finding, close: boolean): string {
  if (f.kind === "rebuilt-component") {
    return `${f.value} rebuilds a component the design system has: use ${f.suggestion ?? "the shared component"}.`;
  }
  if (f.kind === "color" && f.suggestion && !close) {
    return `${f.value} is ${WHAT[f.kind]} with no close token (the nearest is ${f.suggestion}): use a token if one fits, or propose one.`;
  }
  const fix = f.suggestion ? `: use the token ${f.suggestion}` : "; the project has no token for it";
  return `${f.value} is ${WHAT[f.kind]}${fix}.`;
}

function rule(f: Finding): string {
  return f.kind === "color" ? "raw-color" : f.kind === "rebuilt-component" ? "rebuilt-component" : `raw-${f.kind}`;
}

export function reviewDesignSystem(input: CriticInput, options: DesignSystemCriticOptions = {}): CriticFinding[] {
  const { before, after } = input.diff;
  const project = input.project ?? {};
  const values = checkDiff({ before, after, ...(project.tokens?.length ? { tokens: project.tokens } : {}) });
  const rebuilt = project.components?.length ? checkRebuilt({ before, after, components: project.components }) : [];
  const housed = applyHouseRules([...values, ...rebuilt], project.allow ? { allow: project.allow } : undefined);
  // Inline exceptions are read from the files as the step left them; the team rules only when the caller has them.
  const { findings } = applyRules(housed, { contents: after, ...(options.checkRules ? { rules: options.checkRules } : {}) });
  const tokenRgb = new Map<string, Rgb>();
  for (const t of project.tokens ?? []) {
    const rgb = parseColor(t.value);
    if (rgb && !tokenRgb.has(t.name)) tokenRgb.set(t.name, rgb);
  }
  return findings.map((f): CriticFinding => {
    const close = f.kind === "color" ? closeColor(f, tokenRgb) : true;
    const equivalent = f.kind === "rebuilt-component" || (!!f.suggestion && close);
    return {
      critic: DESIGN_SYSTEM_CRITIC_ID,
      severity: !isDraftFile(f.file) && equivalent ? "blocking" : "advice",
      rule: rule(f),
      message: message(f, close),
      file: f.file,
      line: f.line,
    };
  });
}

/** A design-system critic bound to the project's team rules (`checkRulesFor(root)`), for the daemon's check pass. */
export function createDesignSystemCritic(options: DesignSystemCriticOptions = {}): Critic {
  return {
    id: DESIGN_SYSTEM_CRITIC_ID,
    title: "Design system",
    review: (input) => reviewDesignSystem(input, options),
  };
}

/** The design-system critic without team rules (house rules and inline exceptions still apply). */
export const designSystemCritic: Critic = createDesignSystemCritic();

/**
 * Critics in the check pass (#444 RN-11 "Look": "any blocking finding from a critic (P1-3)"; #455's critics). The
 * critics' contract stays `@inspa/protocol`'s `Critic` / `CriticFinding` and `runCritics()`; this is the one adapter
 * that turns their report into check findings, so a critic never needs to know `CheckFinding`:
 *
 * - `severity: "blocking"` blocks (the agent is sent back once); `"advice"` is shown on the step and never sends it back.
 * - `critic` becomes `by`; the kind is `critic`. The message is collapsed to one line and cut to 500 characters
 *   (`CheckFindingSchema`'s line), with the frame selector added when the finding has one, so a critic's text can never
 *   put `- prop: value` lines into the retry prompt.
 * - One source per problem. The check pass's own off-token check is the design-system critic's engine with the same
 *   filters (house rules, inline exceptions, team rules), so that critic is not run here; and a contrast finding a
 *   critic makes on a line the check pass already flagged for contrast is dropped. A raw hex is reported once.
 * - A critic that throws, or returns something malformed, adds nothing and never blocks (`runCritics`).
 *
 * The critics get the step's diff, the project's tokens and `inspa/style.md`, and the frames the renderer shot.
 */
import type { CheckFinding, Critic, CriticFinding, CriticInput } from "@inspa/protocol";
import { accessibilityCritic } from "../critics/accessibility.js";
import { copyCritic, readStyleGuide } from "../critics/copy.js";
import { runCritics } from "../critics/registry.js";
import type { CheckCritic, CheckInput } from "./check-pass.js";

/** The name the adapter has in a check's hooks (each finding carries its own critic's id as `by`). */
export const CRITICS_CHECK_NAME = "critics";

/** The longest message a check finding takes (`LineSchema` in `@inspa/protocol`'s check.ts). */
const MAX_LINE = 500;

/** The critics the check pass runs by default: the built-ins its own checks do not already cover. */
export function checkPassCritics(): Critic[] {
  return [accessibilityCritic, copyCritic];
}

/** A critic finding as one check-finding line: line breaks collapsed, the selector added, at most 500 characters. */
export function criticMessage(f: Pick<CriticFinding, "message" | "selector">): string {
  const text = f.message.replace(/\s*[\r\n]+\s*/g, " ").trim() || "A critic flagged this change.";
  const full = f.selector && !text.includes(f.selector) ? `${text} (${f.selector})` : text;
  return full.length > MAX_LINE ? `${full.slice(0, MAX_LINE - 1).trimEnd()}…` : full;
}

/** A critic finding as a check finding. */
export function checkFindingOf(f: CriticFinding): CheckFinding {
  return {
    kind: "critic",
    message: criticMessage(f),
    ...(f.file ? { file: f.file } : {}),
    ...(f.line ? { line: f.line } : {}),
    by: f.critic,
    blocking: f.severity === "blocking",
  };
}

const at = (file: string | undefined, line: number | undefined) => `${(file ?? "").replace(/\\/g, "/")}:${line ?? 0}`;

/** Drop critic findings the check pass's own findings already report (contrast on the same line). */
export function withoutTwins(found: readonly CriticFinding[], seen: readonly CheckFinding[]): CriticFinding[] {
  const contrast = new Set(seen.filter((f) => f.kind === "contrast" && f.file).map((f) => at(f.file, f.line)));
  return found.filter((f) => !(f.rule === "contrast" && f.file && contrast.has(at(f.file, f.line))));
}

/** `{ name, value }` tokens for a critic, from the check's token input (a list or a name → value map). */
function criticTokens(tokens: CheckInput["tokens"]): Array<{ name: string; value: string }> | undefined {
  if (!tokens) return undefined;
  const list = Array.isArray(tokens)
    ? (tokens as ReadonlyArray<{ name: string; value: string }>).map((t) => ({ name: t.name, value: String(t.value) }))
    : Object.entries(tokens as Record<string, string>).map(([name, value]) => ({ name, value: String(value) }));
  return list.length ? list : undefined;
}

export interface CriticsCheckOptions {
  /** The critics to run; default {@link checkPassCritics}. */
  critics?: readonly Critic[];
  /** `inspa/style.md`'s text; default read from the project root on each look. */
  styleGuide?: string;
}

/** The check-pass hook that runs the critics on a step (one look, one `runCritics`). */
export function criticsCheck(options: CriticsCheckOptions = {}): CheckCritic {
  const critics = options.critics ?? checkPassCritics();
  return {
    name: CRITICS_CHECK_NAME,
    async review(input) {
      const styleGuide = options.styleGuide ?? readStyleGuide(input.root);
      const tokens = criticTokens(input.tokens);
      const frames = new Map<string, string[]>();
      for (const s of input.shots ?? []) frames.set(s.frame, [...(frames.get(s.frame) ?? []), s.path]);
      const criticInput: CriticInput = {
        frames: [...frames].map(([route, screenshots]) => ({ route, states: [], screenshots })),
        diff: { before: { ...input.before }, after: { ...input.after } },
        project: { ...(tokens ? { tokens } : {}), ...(styleGuide ? { styleGuide } : {}) },
      };
      const report = await runCritics(criticInput, { critics });
      return withoutTwins(report.findings, input.seen ?? []).map(checkFindingOf);
    },
  };
}

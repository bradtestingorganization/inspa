/**
 * The check pass and the on-system score (#444, master doc › Canvas screens › E15 › RN-11 Check pass, RN-12 On-system
 * score; Build order › P0-9). inspa ships no model, so it checks the agent's work itself: after every agent step that
 * writes files, before it lands, it looks at what changed and sends the agent back once if it missed.
 *
 * - {@link CheckFindingSchema}: one thing the check found. Kinds are the board's "Look" list: an off-token value, a
 *   text/background pair below 4.5:1, overflow or clipping in a rendered frame, a console error, a layout shift
 *   outside the selection over 2% of the frame, and a critic's finding (P1-3). Only `blocking` findings fail it.
 * - {@link OnSystemScoreSchema}: RN-12, the share of the values a step changed that are tokens or system components.
 *   Counts, so steps add up (a hand-off sums its steps' counts; it never averages their shares).
 * - {@link CheckResultSchema}: one look at a step, attempt 1 or the one retry (attempt 2).
 * - {@link StepCheckSchema}: what a step lands with: the result that landed, the failed first look when it was
 *   retried, and `marked` when it still fails ("Needs a look" in Simple). Never more than one retry.
 *
 * Only the shapes live here; how a step is checked and scored is the engine's (`@inspa/core` check pass).
 */

import { z } from "zod";

/** What the check looks for (master doc › E15 › RN-11 › Look). */
export const CHECK_FINDING_KINDS = ["off-token", "contrast", "overflow", "console", "layout-shift", "critic"] as const;
export const CheckFindingKindSchema = z.enum(CHECK_FINDING_KINDS);

/** The most findings one result keeps; past it, `more` says how many were left out. */
export const MAX_CHECK_FINDINGS = 50;
/** The most screenshots one result keeps (the frames the step touched, in their states and sizes). */
export const MAX_CHECK_SHOTS = 24;
/** At most one retry: attempt 1, then attempt 2. Never a loop. */
export const MAX_CHECK_ATTEMPTS = 2;

/** One line: not blank, no line break. */
const LineSchema = z
  .string()
  .max(500)
  .refine((s) => s.trim() !== "" && !/[\r\n]/.test(s), "one line, not blank");

export const CheckFindingSchema = z.object({
  kind: CheckFindingKindSchema,
  /** What is wrong, in a sentence: "#d92d20 is not a token; use --color-danger". */
  message: LineSchema,
  /** Where, root-relative, when it is in the code. */
  file: z.string().min(1).optional(),
  line: z.number().int().positive().optional(),
  /** The value as written (`#d92d20`, `13px`), when there is one. */
  value: z.string().min(1).optional(),
  /** The token or component to use instead, when one is known (`--color-danger`). */
  suggestion: z.string().min(1).optional(),
  /** The frame it was seen in, for a finding from a render ("Invoices · Empty · sm"). */
  frame: z.string().min(1).optional(),
  /** Who found it: absent for inspa's own checks, else the critic's name (P1-3). */
  by: z.string().min(1).optional(),
  /** A blocking finding fails the check and sends the agent back once; the others are advice. */
  blocking: z.boolean(),
});
export type CheckFinding = z.infer<typeof CheckFindingSchema>;

/** A screenshot of one frame the step touched, kept under `.inspa/` (git-ignored) and attached to the step. */
export const CheckShotSchema = z.object({
  /** The frame's name on the canvas. */
  frame: z.string().min(1),
  /** The state it was rendered in (`Data`, `Empty`), when the frame has states. */
  state: z.string().min(1).optional(),
  /** The size it was rendered at (`md`, `sm`, or `1280×800`). */
  size: z.string().min(1).optional(),
  /** Root-relative path of the image. */
  path: z.string().min(1),
});
export type CheckShot = z.infer<typeof CheckShotSchema>;

/**
 * RN-12: of the values a step changed, how many are tokens, how many are uses of system components, how many are raw.
 * `share` is (tokens + components) / all of them, 0 to 1, and is absent when the step changed no values (nothing to
 * score is not 100%).
 */
export const OnSystemScoreSchema = z
  .object({
    tokens: z.number().int().nonnegative(),
    components: z.number().int().nonnegative(),
    raw: z.number().int().nonnegative(),
    share: z.number().min(0).max(1).optional(),
  })
  .refine((s) => (s.tokens + s.components + s.raw === 0 ? s.share === undefined : s.share !== undefined), "share only when values changed");
export type OnSystemScore = z.infer<typeof OnSystemScoreSchema>;

export const CheckResultSchema = z
  .object({
    /** 1 for the step as the agent first wrote it, 2 for the one retry. */
    attempt: z.number().int().min(1).max(MAX_CHECK_ATTEMPTS),
    /** No blocking finding. */
    passed: z.boolean(),
    findings: z.array(CheckFindingSchema).max(MAX_CHECK_FINDINGS),
    /** Findings left out past {@link MAX_CHECK_FINDINGS} (blocking ones are kept first). */
    more: z.number().int().positive().optional(),
    /** The frames were rendered and looked at; false when only the step's diff was checked. */
    rendered: z.boolean(),
    shots: z.array(CheckShotSchema).max(MAX_CHECK_SHOTS).optional(),
    score: OnSystemScoreSchema,
    /** How long the look took (the budget is 4 s per step on Ledgerly). */
    durationMs: z.number().nonnegative(),
  })
  .refine((r) => r.passed === !r.findings.some((f) => f.blocking), "passed means no blocking finding");
export type CheckResult = z.infer<typeof CheckResultSchema>;

/** What a step lands with. */
export const StepCheckSchema = z
  .object({
    /** The look at what landed: attempt 1 when it passed, else the retry's. */
    result: CheckResultSchema,
    /** With `retried`: the failed first look, whose findings went back to the agent. */
    first: CheckResultSchema.optional(),
    /** The agent was sent back once. */
    retried: z.boolean(),
    /** It landed still failing: "Needs a look". */
    marked: z.boolean(),
  })
  .refine((c) => c.retried === (c.first !== undefined), "first only when retried")
  .refine((c) => c.marked === !c.result.passed, "marked when what landed still fails")
  .refine((c) => !c.first || (!c.first.passed && c.first.attempt === 1 && c.result.attempt === 2), "a retry follows a failed first look");
export type StepCheck = z.infer<typeof StepCheckSchema>;

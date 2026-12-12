/**
 * Explore drafts (#446, master doc › Product features › Explore without Figma; Canvas screens › E15 › FR-19): loose
 * work beside a screen that commits no code. An explore draft is kept on `refs/inspa/explore/<session>`, outside the
 * working tree, the session branch and every hand-off, until Make it real moves it into `inspa/drafts/` or onto a
 * route. This is its record; the files are kept beside it (`packages/core/src/explore-drafts.ts`, `docs/drafts.md`).
 */

import { z } from "zod";
import { OnSystemScoreSchema } from "./check.js";

/**
 * The fidelity dial's three settings (FR-18): `lo-fi` draws a frame as a wireframe, `mid` keeps real type and layout
 * in greyscale, `real` is the app as it ships. A view only: the code never changes. An explore draft starts lo-fi.
 */
export const FIDELITIES = ["lo-fi", "mid", "real"] as const;
export const FidelitySchema = z.enum(FIDELITIES);
export type Fidelity = z.infer<typeof FidelitySchema>;

/** An explore draft's id: lower-case letters, digits and hyphens (not first or last), at most 64 characters, as a draft name. */
export const ExploreDraftIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);

/** A frame state's id as a parent names it (E04 FR-3): `empty`, `error`, `loading` or a fixtures file's name. */
export const ExploreStateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

/**
 * The screen an explore draft sits beside: its route in the app and, when known, the file that renders it. Null for
 * a draft in an explore project that has no route yet (P0-12). `state` is the frame state the screen was pinned to
 * when it was explored (DX-11, #1539: "Invoices · empty"); absent for the screen's default state.
 */
export const ExploreParentSchema = z.object({
  route: z.string().regex(/^\//),
  file: z.string().min(1).optional(),
  state: ExploreStateIdSchema.optional(),
});
export type ExploreParent = z.infer<typeof ExploreParentSchema>;

/** What was asked and by whom, the same words a draft's `intent.md` keeps (`## Asked`, `by`, `references`). */
export const ExploreIntentSchema = z.object({
  asked: z.string().min(1),
  by: z.string().optional(),
  references: z.array(z.string()).default([]),
});
export type ExploreIntent = z.infer<typeof ExploreIntentSchema>;

/**
 * What the check pass measured for an option (E15 › RN-13 Option criteria, Build order P0-11): computed by the check
 * pass on the option's diff (core `optionMetrics`, #456), never by the agent. Every ×3 option carries them on the
 * options route, and an option that loses a pick keeps them. A number that couldn't be measured is absent, never 0.
 */
export const OptionMetricsSchema = z.object({
  /** RN-12: the share of the values the option changed that are tokens or system components, 0 to 1. Absent when it changed no values (nothing to score is not 100%). */
  onSystem: z.number().min(0).max(1).optional(),
  /** The counts behind `onSystem` (RN-12). */
  score: OnSystemScoreSchema.optional(),
  /** Accessibility findings the option added (the accessibility critic), contrast left to `contrastIssues`. */
  a11yFindings: z.number().int().nonnegative().optional(),
  /** Text/background pairs below WCAG AA (4.5:1) that the option's change sets. */
  contrastIssues: z.number().int().nonnegative().optional(),
  /** Blocking findings in all: what the check pass would send back. */
  blocking: z.number().int().nonnegative().optional(),
  /** The app's built size with the option minus without it, in bytes. Absent when the app couldn't be built. */
  bundleDeltaBytes: z.number().int().optional(),
  /** The same in KB, as records kept before #456 wrote it. */
  bundleDeltaKb: z.number().finite().optional(),
  /** LCP with the option minus without it, in ms; only where the app can be measured (not measured yet). */
  lcpDeltaMs: z.number().finite().optional(),
});
export type OptionMetrics = z.infer<typeof OptionMetricsSchema>;

/**
 * An option that lost a pick (master doc › Decisions › "Losing options", P1-2, RN-8): which pick it lost to, the
 * reasons from the vote, and its metrics. The canvas shows such a draft with a Rejected chip.
 */
export const ExploreRejectedSchema = z.object({
  /** The pick it lost: the name of the options run (`onboarding`). */
  pick: z.string().min(1),
  /** Its letter in that run (`A`). */
  option: z
    .string()
    .regex(/^[A-Z]$/)
    .optional(),
  /** What won: the letter (`B`) or the mix (`header from A, table from B`). */
  won: z.string().min(1).optional(),
  /** The vote's reasons it lost (`too busy`). */
  reasons: z.array(z.string()).default([]),
  votes: z.number().int().nonnegative().optional(),
  /** The criteria the pick was judged on. */
  criteria: z.array(z.string()).optional(),
  metrics: OptionMetricsSchema.optional(),
});
export type ExploreRejected = z.infer<typeof ExploreRejectedSchema>;

/** One explore draft. `files` are its own files, relative to the draft (`A.tsx`), written as if it lived in `inspa/drafts/<id>/`. */
export const ExploreDraftRecordSchema = z.object({
  id: ExploreDraftIdSchema,
  parent: ExploreParentSchema.nullable(),
  intent: ExploreIntentSchema,
  fidelity: FidelitySchema,
  /** ISO time it was made. */
  createdAt: z.string(),
  files: z.array(z.string().min(1)),
  /** Set when the draft is an option that lost a pick. Older records have none. */
  rejected: ExploreRejectedSchema.optional(),
});
export type ExploreDraftRecord = z.infer<typeof ExploreDraftRecordSchema>;

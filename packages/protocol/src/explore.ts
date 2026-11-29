/**
 * Explore drafts (#446, master doc › Product features › Explore without Figma; Canvas screens › E15 › FR-19): loose
 * work beside a screen that commits no code. An explore draft is kept on `refs/inspa/explore/<session>`, outside the
 * working tree, the session branch and every hand-off, until Make it real moves it into `inspa/drafts/` or onto a
 * route. This is its record; the files are kept beside it (`packages/core/src/explore-drafts.ts`, `docs/drafts.md`).
 */

import { z } from "zod";

/**
 * The fidelity dial's three settings (FR-18): `lo-fi` draws a frame as a wireframe, `mid` keeps real type and layout
 * in greyscale, `real` is the app as it ships. A view only: the code never changes. An explore draft starts lo-fi.
 */
export const FIDELITIES = ["lo-fi", "mid", "real"] as const;
export const FidelitySchema = z.enum(FIDELITIES);
export type Fidelity = z.infer<typeof FidelitySchema>;

/** An explore draft's id: lower-case letters, digits and hyphens (not first or last), at most 64 characters, as a draft name. */
export const ExploreDraftIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);

/**
 * The screen an explore draft sits beside: its route in the app and, when known, the file that renders it. Null for
 * a draft in an explore project that has no route yet (P0-12).
 */
export const ExploreParentSchema = z.object({
  route: z.string().regex(/^\//),
  file: z.string().min(1).optional(),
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
 * What the check pass measured for an option (E15 › RN-13): the caller supplies them, never the agent; drafts only
 * keeps them. `onSystem` is the share of values on the design system (0 to 1), `contrastIssues` a count, the deltas
 * against the screen before.
 */
export const OptionMetricsSchema = z.object({
  onSystem: z.number().finite().optional(),
  contrastIssues: z.number().int().nonnegative().optional(),
  bundleDeltaKb: z.number().finite().optional(),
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

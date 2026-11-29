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

/** One explore draft. `files` are its own files, relative to the draft (`A.tsx`), written as if it lived in `inspa/drafts/<id>/`. */
export const ExploreDraftRecordSchema = z.object({
  id: ExploreDraftIdSchema,
  parent: ExploreParentSchema.nullable(),
  intent: ExploreIntentSchema,
  fidelity: FidelitySchema,
  /** ISO time it was made. */
  createdAt: z.string(),
  files: z.array(z.string().min(1)),
});
export type ExploreDraftRecord = z.infer<typeof ExploreDraftRecordSchema>;

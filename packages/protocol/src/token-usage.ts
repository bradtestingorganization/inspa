/**
 * Where each token is used (TK-3, #1608; master doc › PM-Specs-TK, V3-07 Inspector "Used on").
 *
 * `GET /api/tokens/usage?token=--color-accent` answers {@link TokenUsageSchema}: every place in the project's source that
 * uses the token, with the component that place belongs to and the app routes (screens) that draw it. A use is
 * - a CSS `var(--x)` (in a stylesheet, an inline style or a string),
 * - a Tailwind utility class generated from a v4 `@theme` token (`bg-accent` for `--color-accent`, `p-4` for `--spacing`,
 *   `rounded-lg` for `--radius-lg`), or an arbitrary value naming it (`bg-[--x]`, `bg-(--x)`, `bg-[var(--x)]`),
 * - a JS/TS read of an imported token JSON key (`tokens["color-accent"]`, `tokens.color.accent`).
 * Declarations are not uses.
 *
 * `GET /api/tokens/usage` (no `token`) answers {@link TokenUsageCountsSchema}: every token the project defines with its
 * use count, unused ones included (`count: 0`), so the token panel can say "Not used".
 */

import { z } from "zod";

/** One use of a token. `file` is root-relative POSIX, `line` 1-based. */
export const TokenUseSchema = z.object({
  file: z.string().min(1).max(1000),
  line: z.number().int().min(1),
  /** The component the use belongs to: the enclosing component, or for a stylesheet the component that imports it. */
  component: z.string().min(1).max(200).optional(),
  /** The app routes (screens) that draw this file, when the route map (SR-1) reaches it. */
  route: z.array(z.string().min(1).max(1000)).optional(),
});
export type TokenUse = z.infer<typeof TokenUseSchema>;

/** `GET /api/tokens/usage?token=`. `total` counts every use; `uses` may be capped. */
export const TokenUsageSchema = z.object({
  token: z.string().min(1).max(200),
  uses: z.array(TokenUseSchema),
  total: z.number().int().min(0),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

/** `GET /api/tokens/usage`: use counts per token, the project's unused tokens included with `count: 0`. */
export const TokenUsageCountsSchema = z.object({
  tokens: z.array(z.object({ token: z.string().min(1).max(200), count: z.number().int().min(0) })),
  /** How long the (incremental) index took, in milliseconds. */
  ms: z.number().min(0).optional(),
});
export type TokenUsageCounts = z.infer<typeof TokenUsageCountsSchema>;

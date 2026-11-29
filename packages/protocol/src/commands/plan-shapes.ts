/**
 * The plain shapes the agent adapters read from a plan (#200, part 2b): the planned options (`VariantDirection`,
 * `VariantPlan`), Plan first's plan (`EditPlan`), and a pasted Figma link (`FigmaReference`). Moved byte-identical
 * from core's `plan.ts`, `edit-plan.ts` and `figma.ts`, which re-export them.
 * Plain types for now: `OptionDirectionSchema` (`./variants.ts`) is `VariantDirection`'s wire mirror. Core's `ApprovedPlan`
 * stays in core until @inspa/ui drops its own `ApprovedPlan` (ui re-exports this package's types, so the names clash).
 */

/** One planned option: a short name plus the concrete changes it makes. */
export interface VariantDirection {
  /** Short name, e.g. `Compact`. */
  name: string;
  /** Concrete changes in design terms and tokens, e.g. `row height 48→36 (--space-2 padding)`. */
  changes: string[];
}

export interface VariantPlan {
  directions: VariantDirection[];
  /** True when the agent planned the directions; false for the generic fallback. */
  planned: boolean;
  /** Shown to the designer when planning fell back (why, and what happens instead). */
  note?: string;
}

/** What the agent proposes before editing. */
export interface EditPlan {
  /** The numbered steps, in design terms (each one line). */
  steps: string[];
  /** Files it expects to touch, root-relative. */
  files: string[];
  /** Components it expects to touch, e.g. `InvoiceTable`. */
  components: string[];
  /** Design tokens it expects to use or change, e.g. `--color-accent`. */
  tokens: string[];
  /** Up to `MAX_PLAN_QUESTIONS` questions for the designer. */
  questions: string[];
}

/** A Figma design link, as the agent sees it. */
export interface FigmaReference {
  /** The link as the designer pasted it. */
  url: string;
  /** The file key from the link, e.g. `AbC123xyz`. */
  fileKey: string;
  /** The frame's node id in API form (`12:34`), when the link points at one. */
  nodeId?: string;
  /** The project's Figma MCP server, when one is configured: the agent reads the frame through it. */
  mcp?: { server: string; config: Record<string, unknown> };
}

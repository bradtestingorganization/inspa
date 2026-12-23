/**
 * The plain shapes the agent adapters read from a plan (#200, part 2b): the planned options (`VariantDirection`,
 * `VariantPlan`) and Plan first's plan (`EditPlan`). Moved byte-identical from core's `plan.ts` and `edit-plan.ts`,
 * which re-export them.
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

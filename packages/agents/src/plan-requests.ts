/**
 * What the planners get (#200, part 2): moved byte-identical from `@inspa/core`'s plan.ts and edit-plan.ts with the
 * adapter interface, which names them. `@inspa/core` re-exports them from there, so its callers are unchanged.
 */
import type { EditContext } from "./adapter.js";
import type { SkillText } from "./skills.js";

/** What the planner gets: the designer's request, the element context, and how many options. */
export interface PlanRequest {
  prompt: string;
  context: EditContext;
  /** The skill the designer picked (skills.ts). */
  skill?: SkillText;
  n: number;
}

/** The plan the designer approved: the (edited) steps plus their answers to the questions. */
export interface ApprovedPlan {
  steps: string[];
  answers?: Array<{ question: string; answer: string }>;
}

/** What the planner gets: the designer's request and the element context. */
export interface EditPlanRequest {
  prompt: string;
  context: EditContext;
  /** The skill the designer picked (skills.ts). */
  skill?: SkillText;
}

// moved to @inspa/agents (#200, part 2): plan first (src/edit-plan.ts). Core's callers and tests keep importing
// "./edit-plan.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  buildEditPlanPrompt,
  describeApprovedPlan,
  EditPlanError,
  MAX_PLAN_LINE,
  MAX_PLAN_QUESTIONS,
  MAX_PLAN_STEPS,
  MAX_PLAN_TOUCHES,
  normalizeApprovedPlan,
  parseEditPlan,
  planEdit,
  planSuggestion,
  type ApprovedPlan,
  type EditPlan,
  type EditPlanRequest,
  type PlanEditOptions,
} from "@inspa/agents";

// moved to @inspa/agents (#200, part 2): variant planning (src/plan.ts). Core's callers and tests keep importing
// "./plan.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  buildPlanPrompt,
  describeDirection,
  describeElementContext,
  extractJson,
  fallbackPlan,
  MAX_CHANGE_LENGTH,
  MAX_CHANGES,
  MAX_DIRECTION_NAME,
  normalizeDirections,
  outsideScope,
  parsePlan,
  PlanParseError,
  planVariants,
  scopeFiles,
  type PlanRequest,
  type PlanVariantsOptions,
  type VariantDirection,
  type VariantPlan,
} from "@inspa/agents";

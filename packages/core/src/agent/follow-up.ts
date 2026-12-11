// moved to @inspa/agents (#200, part 2): what a follow-up of a run inherits (src/follow-up.ts). scheduler.ts and
// claude-warm.ts keep importing "./follow-up.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  ACTIVE_RUN_STATES,
  FOLLOWABLE_RUN_STATES,
  FollowUpError,
  followUpBase,
  followUpContext,
  followUpHistory,
  type FollowUpInput,
  type FollowUpPlan,
  type ParentRun,
  planFollowUp,
  type RunState,
  type RunStepInfo,
} from "@inspa/agents";

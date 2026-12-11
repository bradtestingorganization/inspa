// moved to @inspa/agents (#200, part 2): the warm Claude session and its pool (src/claude-warm.ts). claude.ts and the
// tests keep importing "./claude-warm.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  closeWarmAgents,
  defaultWarmPool,
  MAX_WARM_EDITS,
  WARM_FIRST_MESSAGE_MS,
  WARM_IDLE_MS,
  WarmClaudeSession,
  WarmFailure,
  WarmPool,
  type StartupFn,
  type WarmQueryLike,
  type WarmQueryStream,
  type WarmSessionOptions,
} from "@inspa/agents";

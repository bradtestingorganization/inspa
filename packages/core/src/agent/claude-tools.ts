// moved to @inspa/agents (#200, part 2): the tool allow-list, the path guard and the per-edit EditGuard
// (src/claude-tools.ts), and the SDK message shapes (src/claude-sdk.ts). claude.ts, claude-warm.ts, fake.ts and the
// tests keep importing them from here; part 3 drops this file once they import @inspa/agents themselves.
export {
  ALLOWED_TOOLS,
  buildClaudeContent,
  checkToolUse,
  claudeUserMessage,
  describeTool,
  DISALLOWED_TOOLS,
  disallowedToolsFor,
  EditGuard,
  preToolUseHooks,
  SCOPED_DISALLOWED_TOOLS,
  WRITE_TOOLS,
  type ClaudeContentBlock,
  type QueryFn,
  type SdkMessage,
  type SdkUserMessage,
  type ToolDecision,
  type ToolScope,
} from "@inspa/agents";

// moved to @inspa/agents (#200, part 2): the Codex SDK adapter (src/openai.ts). settings.ts, agent/index.ts and the
// tests keep importing "./openai.js"; part 3 drops this file once they import @inspa/agents themselves.
export {
  CODEX_CONFIG,
  CODEX_GUEST_CONFIG,
  CODEX_GUEST_UNAVAILABLE,
  codexClientOptions,
  codexGuestRefusal,
  codexThreadOptions,
  OpenAIAgent,
  openaiModelId,
  OPENAI_DEFAULT_MODEL,
  OPENAI_MODELS,
  OPENAI_SDK,
  type CodexClientOptions,
  type CodexEvent,
  type CodexInput,
  type CodexItem,
  type CodexLike,
  type CodexThreadLike,
  type CodexThreadOptions,
  type OpenAIAgentOptions,
  type OpenAIModel,
} from "@inspa/agents";

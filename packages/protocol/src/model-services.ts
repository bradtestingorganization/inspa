/**
 * The services a person can add to the chat with their own API key, by the id a run is credited to and the name on
 * screen. How each is reached is in `@inspa/agents` (model-services.ts).
 */
export const MODEL_SERVICE_NAMES = {
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  zai: "Z.ai",
  kimi: "Kimi",
  deepseek: "DeepSeek",
  "claude-api": "Claude API",
} as const;

export type ModelServiceId = keyof typeof MODEL_SERVICE_NAMES;

export const MODEL_SERVICE_IDS = Object.keys(MODEL_SERVICE_NAMES) as ModelServiceId[];

export const isModelService = (id: unknown): id is ModelServiceId => typeof id === "string" && Object.hasOwn(MODEL_SERVICE_NAMES, id);

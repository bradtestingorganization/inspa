import { describe, expect, it } from "vitest";
import { claudeModelName, claudeModels, codexModels } from "./agent-models.js";
import { parseServiceModels } from "./model-services.js";

const ALL = ["low", "medium", "high", "xhigh", "max"];
const rows = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", supportedEffortLevels: ALL },
  { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus", supportedEffortLevels: ALL },
  { value: "sonnet", resolvedModel: "claude-sonnet-5", displayName: "Sonnet", supportedEffortLevels: ["low", "medium", "high"] },
  { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku" },
];

describe("Claude Code's models", () => {
  it("are named with their version, and the one that runs when nobody picked is known", () => {
    const { models, usual } = claudeModels(rows, { model: "claude-opus-5-5", effort: "medium" });
    expect(models.map((m) => [m.id, m.name])).toEqual([
      ["opus", "Opus 5.5"],
      ["sonnet", "Sonnet 5"],
      ["haiku", "Haiku 4.5"],
    ]);
    expect(usual).toBe("opus");
    expect(models[0]).toMatchObject({ efforts: ALL, effort: "medium" });
    expect(models[1]).toMatchObject({ efforts: ["low", "medium", "high"] });
    expect(models[2]).not.toHaveProperty("efforts");
  });

  it("read the picked model's own effort, and still say which one is the usual one", () => {
    const { models, usual } = claudeModels(rows, { model: "claude-sonnet-5", effort: "high" }, "sonnet");
    expect(usual).toBe("opus");
    expect(models.find((m) => m.id === "sonnet")?.effort).toBe("high");
    expect(models.find((m) => m.id === "opus")).not.toHaveProperty("effort");
  });

  it("include one the person set themselves that isn't on the list", () => {
    const { models, usual } = claudeModels(rows, { model: "claude-opus-4-1-20250805", effort: null });
    expect(usual).toBe("default");
    expect(models[0]).toEqual({ id: "default", name: "Opus 4.1", hint: "" });
  });

  it("are named from an older Claude Code that says nothing of the model in use", () => {
    expect(claudeModels(rows).usual).toBe("default");
    expect(claudeModels(rows).models[0]?.name).toBe("Opus 5.5");
  });

  it("are named on Bedrock and Vertex too", () => {
    expect(claudeModelName("us.anthropic.claude-opus-4-1-20250805-v1:0")).toBe("Opus 4.1");
    expect(claudeModelName("us.anthropic.claude-sonnet-5")).toBe("Sonnet 5");
    expect(claudeModelName("claude-haiku-4-5@20251001")).toBe("Haiku 4.5");
    expect(claudeModelName("my-deployment")).toBeUndefined();
  });
});

describe("Codex's models", () => {
  const row = (id: string, displayName: string, more: object = {}) => ({
    id,
    displayName,
    hidden: false,
    supportedReasoningEfforts: ["low", "medium", "ultra"].map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: "low",
    ...more,
  });
  const list = {
    data: [
      row("gpt-6.1-sol", "GPT-6.1-Sol", { isDefault: true }),
      row("gpt-5.6-sol", "GPT-5.6-Sol", { upgrade: "gpt-6-sol" }),
      row("x", "X", { hidden: true }),
    ],
  };

  it("leave out hidden and replaced ones, and the step that starts more agents", () => {
    expect(codexModels(list, { config: { model: null } })).toEqual({
      models: [{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", hint: "Everyday work", efforts: ["low", "medium"], effort: "low" }],
      usual: "gpt-6.1-sol",
    });
  });

  it("follow the person's own Codex settings", () => {
    const own = codexModels(list, { config: { model: "gpt-5.6-sol", model_reasoning_effort: "medium" } });
    expect(own.usual).toBe("gpt-5.6-sol");
    expect(own.models.map((m) => m.effort)).toEqual(["medium", "medium"]);
    expect(codexModels(list, { config: { model: "local-model" } })).toMatchObject({ usual: "default", models: [{ id: "default", name: "local-model" }, {}] });
  });

  it("are none when the reply isn't one", () => {
    expect(codexModels(undefined, null)).toEqual({ models: [] });
  });
});

it("a service's list says how much each model can think", () => {
  const model = (id: string, reasoning: object) => ({
    id,
    type: "chat",
    capabilities: { tools: { supported: true }, reasoning },
    modalities: { input: ["image"] },
  });
  const list = parseServiceModels("opencode", { data: [model("a", { effort: ["none", "max", "low"] }), model("b", { effort: ["max"] }), model("c", {})] });
  expect(list.map((m) => m.efforts)).toEqual([["low", "max"], undefined, undefined]);
});

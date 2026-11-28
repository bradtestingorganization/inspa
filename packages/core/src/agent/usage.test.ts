import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeAgent,
  claudeUsage,
  codexUsage,
  cursorUsage,
  FAKE_USAGE,
  FakeAgent,
  isWellFormedUsage,
  OpenAIAgent,
  sumUsage,
  type CodexEvent,
  type CodexLike,
  type EditTask,
  type SdkMessage,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-usage-"));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task: EditTask = { prompt: "make it pop", context: { target: { file: "src/App.tsx", line: 6 } } };

function claudeQuery(result: SdkMessage) {
  return () =>
    (async function* (): AsyncGenerator<SdkMessage> {
      yield result;
    })();
}

function codexWith(events: CodexEvent[]): CodexLike {
  return {
    startThread: () => ({
      async runStreamed() {
        return {
          events: (async function* () {
            for (const e of events) yield e;
          })(),
        };
      },
    }),
  };
}

describe("agent usage per run (#995)", () => {
  it("ClaudeAgent maps the result message's usage and total_cost_usd (cache tokens count as input)", async () => {
    const query = claudeQuery({
      type: "result",
      subtype: "success",
      result: "Done.",
      usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 45 },
      total_cost_usd: 0.0421,
      modelUsage: { "claude-opus-4-5": {} },
    });
    const out = await new ClaudeAgent({ query }).run(task, { cwd: dir });
    expect(out.usage).toEqual({ provider: "claude", model: "claude-opus-4-5", inputTokens: 3210, outputTokens: 45, costUsd: 0.0421 });
    // The model asked for wins over modelUsage.
    const chosen = await new ClaudeAgent({ query, model: "sonnet" }).run(task, { cwd: dir });
    expect(chosen.usage?.model).toBe("sonnet");
  });

  it("ClaudeAgent leaves usage undefined when the SDK reports none, and missing fields undefined", async () => {
    const none = await new ClaudeAgent({ query: claudeQuery({ type: "result", subtype: "success", result: "Done." }) }).run(task, { cwd: dir });
    expect(none).not.toHaveProperty("usage");
    const costOnly = await new ClaudeAgent({
      query: claudeQuery({ type: "result", subtype: "success", result: "Done.", total_cost_usd: 0.5 }),
    }).run(task, { cwd: dir });
    expect(costOnly.usage).toEqual({ provider: "claude", costUsd: 0.5 });
    expect(costOnly.usage).not.toHaveProperty("inputTokens");
    expect(costOnly.usage).not.toHaveProperty("outputTokens");
  });

  it("OpenAIAgent maps turn.completed usage (cached input is already in input_tokens); no cost", async () => {
    const codex = codexWith([
      { type: "item.completed", item: { id: "m", type: "agent_message", text: "Done." } },
      { type: "turn.completed", usage: { input_tokens: 900, cached_input_tokens: 400, output_tokens: 70 } },
    ]);
    const out = await new OpenAIAgent({ codex, model: "gpt-6-luna" }).run(task, { cwd: dir });
    expect(out.usage).toEqual({ provider: "openai", model: "gpt-6-luna", inputTokens: 900, outputTokens: 70 });
    expect(out.usage).not.toHaveProperty("costUsd");
    const bare = codexWith([
      { type: "item.completed", item: { id: "m", type: "agent_message", text: "Done." } },
      { type: "turn.completed" },
    ]);
    expect(await new OpenAIAgent({ codex: bare }).run(task, { cwd: dir })).not.toHaveProperty("usage");
  });

  it("the pure mappers never make up a 0 and ignore junk values", () => {
    expect(claudeUsage({})).toBeUndefined();
    expect(claudeUsage({ usage: { output_tokens: 5 } })).toEqual({ provider: "claude", outputTokens: 5 });
    expect(claudeUsage({ usage: { input_tokens: -1, output_tokens: "7" }, total_cost_usd: NaN })).toBeUndefined();
    expect(codexUsage(undefined)).toBeUndefined();
    expect(codexUsage({ input_tokens: 0, output_tokens: 3 })).toEqual({ provider: "openai", inputTokens: 0, outputTokens: 3 });
    expect(cursorUsage(null)).toBeUndefined();
    expect(cursorUsage({ input_tokens: 5, output_tokens: 2 }, "gpt-5")).toEqual({ provider: "cursor", model: "gpt-5", inputTokens: 5, outputTokens: 2 });
  });

  it("the FakeAgent reports a fixed small usage on every run", async () => {
    const out = await new FakeAgent().run(task, { cwd: dir });
    expect(out.usage).toEqual(FAKE_USAGE);
    expect(out.usage).toEqual({ provider: "fake", model: "fake", inputTokens: 100, outputTokens: 20, costUsd: 0.001 });
    expect(isWellFormedUsage(out.usage)).toBe(true);
  });

  it("sumUsage totals options per field, keeping only what any run reported", () => {
    expect(sumUsage([])).toBeUndefined();
    expect(sumUsage([undefined, undefined])).toBeUndefined();
    expect(sumUsage([FAKE_USAGE, FAKE_USAGE, FAKE_USAGE])).toEqual({
      provider: "fake",
      model: "fake",
      inputTokens: 300,
      outputTokens: 60,
      costUsd: expect.closeTo(0.003, 10),
    });
    const mixed = sumUsage([
      { provider: "openai", model: "a", inputTokens: 10, outputTokens: 1 },
      undefined,
      { provider: "openai", model: "b", inputTokens: 5 },
    ]);
    expect(mixed).toEqual({ provider: "openai", inputTokens: 15, outputTokens: 1 });
    expect(mixed).not.toHaveProperty("costUsd");
    expect(sumUsage([{ provider: "claude", costUsd: 1 }, { provider: "openai", outputTokens: 2 }])).toEqual({
      provider: "claude+openai",
      outputTokens: 2,
      costUsd: 1,
    });
  });

  it("isWellFormedUsage accepts undefined and real usage, rejects junk", () => {
    expect(isWellFormedUsage(undefined)).toBe(true);
    expect(isWellFormedUsage({ provider: "x", outputTokens: 1 })).toBe(true);
    expect(isWellFormedUsage({ provider: "x" })).toBe(false);
    expect(isWellFormedUsage({ provider: "", outputTokens: 1 })).toBe(false);
    expect(isWellFormedUsage({ provider: "x", inputTokens: -1 })).toBe(false);
    expect(isWellFormedUsage({ provider: "x", costUsd: "1" })).toBe(false);
    expect(isWellFormedUsage(null)).toBe(false);
  });
});

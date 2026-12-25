// The person's own API keys for other companies' models, and what a run on one is given. No agent or network.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent, getAgentFor, type EditTask, type QueryFn } from "./index.js";
import { addedModelServices, modelKeysPath, readModelService, writeModelService } from "./model-keys.js";
import { providerCatalog, resolveAgentSettings, writeSettings } from "./settings.js";
import { writeAgentChoice } from "./user-settings.js";

const KEY = ["test", "key", "123456"].join("-");
let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-model-keys-"));
  env = { INSPA_CONFIG_DIR: join(dir, "cfg"), PATH: "/bin" };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const task: EditTask = { prompt: "Bigger", context: { target: { file: "src/App.tsx", line: 1, column: 1 } } } as EditTask;
/** Claude Code, answering `msgs`; keeps the options it was started with. */
function claude(...msgs: object[]) {
  const seen: Array<Record<string, unknown>> = [];
  const query = (({ options }: { options: Record<string, unknown> }) => {
    seen.push(options);
    return (async function* () {
      yield* msgs;
    })();
  }) as unknown as QueryFn;
  return { query, seen };
}
const DONE = { type: "result", subtype: "success", result: "Done.", total_cost_usd: 3, usage: { input_tokens: 5, output_tokens: 2 } };

describe("the saved keys", () => {
  it("are in a file of the person's own, beside their settings; removing one leaves the others", async () => {
    await Promise.all([writeModelService("opencode", { key: KEY, address: 1 }, { env }), writeModelService("kimi", { key: "other-key" }, { env })]);
    const file = modelKeysPath({ env });
    expect(file).toBe(join(dir, "cfg", "model-keys.json"));
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(addedModelServices({ env }).sort()).toEqual(["kimi", "opencode"]);
    expect(readModelService("opencode", { env })).toMatchObject({ key: KEY, address: 1, model: "glm-5.3-flash" });
    await writeModelService("opencode", null, { env });
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
    expect(addedModelServices({ env })).toEqual(["kimi"]);
  });

  it("a broken file is no keys, not a crash", async () => {
    await writeModelService("kimi", { key: KEY }, { env });
    writeFileSync(modelKeysPath({ env }), "{ nope");
    expect(addedModelServices({ env })).toEqual([]);
  });
});

describe("the chat on a model service", () => {
  it("runs every kind of call on the picked model, whatever model the project keeps for Claude; the project never holds the key", async () => {
    await writeSettings(dir, { model: "opus" });
    await writeModelService("opencode", { key: KEY, model: "glm-5.4" }, { env });
    await writeAgentChoice("opencode", { env });
    expect(resolveAgentSettings(dir, env)).toMatchObject({ provider: "opencode", edit: "glm-5.4", options: "glm-5.4", plan: "glm-5.4" });
    expect(getAgentFor(dir, "options", env)).toMatchObject({ name: "opencode", model: "glm-5.4" });
    expect(JSON.stringify(providerCatalog("/nowhere", env))).not.toContain(KEY);
    expect(providerCatalog("/nowhere", env).at(-1)).toMatchObject({ id: "opencode", label: "OpenCode" });
    expect(readFileSync(join(dir, ".inspa", "settings.json"), "utf8")).not.toContain(KEY);
    await writeAgentChoice("claude", { env });
    expect(resolveAgentSettings(dir, env)).toMatchObject({ provider: "claude", edit: "opus" });
  });

  it("is a Claude Code run with the same limits, credited to the service, with no made-up price", async () => {
    const plain = claude(DONE);
    const other = claude(DONE);
    await new ClaudeAgent({ query: plain.query, env, model: "x" }).run(task, { cwd: dir });
    const done = await new ClaudeAgent({ query: other.query, env, model: "x", service: { id: "zai", key: KEY } }).run(task, { cwd: dir });
    const limits = ({ tools, disallowedTools, permissionMode, settingSources, strictMcpConfig, maxTurns }: Record<string, unknown>) => ({
      tools,
      disallowedTools,
      permissionMode,
      settingSources,
      strictMcpConfig,
      maxTurns,
    });
    expect(limits(other.seen[0]!)).toEqual(limits(plain.seen[0]!));
    expect(other.seen[0]!.disallowedTools).toContain("Read(**/.inspa/server.json)");
    expect(other.seen[0]!.env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic" });
    expect(done.usage).toEqual({ provider: "zai", model: "x", inputTokens: 5, outputTokens: 2 });
  });

  it("a guest's run gets the service and nothing else of the host's", async () => {
    const { query, seen } = claude(DONE);
    const host = { ...env, GITHUB_TOKEN: "host" };
    await new ClaudeAgent({ query, env: host, model: "x", service: { id: "kimi", key: KEY } }).run({ ...task, sandbox: "guest" }, { cwd: dir });
    expect(seen[0]!.env).toMatchObject({ PATH: "/bin", ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_DEFAULT_OPUS_MODEL: "x" });
    expect(seen[0]!.env).not.toHaveProperty("GITHUB_TOKEN");
  });

  it("says what to do in the service's name, without the key the service repeated", async () => {
    const fail = async (said: string, key = KEY) => {
      const { query } = claude({ type: "result", subtype: "error_during_execution", errors: [said] });
      return new ClaudeAgent({ query, env, model: "x", service: { id: "deepseek", key } }).run(task, { cwd: dir }).catch((e: unknown) => e);
    };
    const refused = await fail(`API Error: 401 your key ${KEY} is invalid`);
    expect(refused).toMatchObject({ kind: "auth", hint: expect.stringMatching(/^You are signed out of DeepSeek\./) });
    expect(String((refused as Error).message)).not.toContain(KEY);
    expect(await fail("API Error: 402 Insufficient Balance")).toMatchObject({ kind: "no-credit" });
    expect(await fail("", "")).toMatchObject({ kind: "auth" });
  });
});

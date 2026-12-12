import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent } from "./agent/claude.js";
import { FakeAgent } from "./agent/fake.js";
import { getAgent, getAgentFor } from "./agent/index.js";
import { parseSettings, readSettings, resolveAgentSettings, settingsPath, writeSettings } from "./settings.js";
import { fakeCredentialUrl } from "../test-secrets.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-settings-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("agent settings (#524)", () => {
  it("defaults to Claude on its default model when there is no file", () => {
    expect(readSettings(root)).toEqual({ schemaVersion: 1 });
    expect(resolveAgentSettings(root, {})).toEqual({ provider: "claude", edit: "default", options: "default", plan: "default", env: {} });
  });

  it("writes .inspa/settings.json (git-ignored), merges patches and resets a field with null", async () => {
    await writeSettings(root, { model: "opus", optionsModel: "sonnet" });
    expect(readFileSync(path.join(root, ".inspa", ".gitignore"), "utf8")).toContain("*");
    await writeSettings(root, { planModel: "haiku" });
    expect(readSettings(root)).toEqual({ schemaVersion: 1, model: "opus", optionsModel: "sonnet", planModel: "haiku" });
    expect(resolveAgentSettings(root, {})).toMatchObject({ edit: "opus", options: "sonnet", plan: "haiku" });
    await writeSettings(root, { optionsModel: null, planModel: "" });
    expect(readSettings(root)).toEqual({ schemaVersion: 1, model: "opus" });
    // Options and planning fall back to the edit model.
    expect(resolveAgentSettings(root, {})).toMatchObject({ edit: "opus", options: "opus", plan: "opus" });
  });

  it("rejects an unknown provider and a malformed model id; accepts openai", async () => {
    expect(() => parseSettings({ provider: "cursor" })).toThrow(/provider/);
    expect(() => parseSettings({ model: "two words" })).toThrow(/model id/);
    // OpenAI Codex is pickable now that its adapter exists (#530).
    await expect(writeSettings(root, { provider: "openai" })).resolves.toMatchObject({ provider: "openai" });
    expect(parseSettings({ model: " claude-sonnet-5 " })).toEqual({ schemaVersion: 1, model: "claude-sonnet-5" });
  });

  it("ignores a corrupt file", () => {
    mkdirSync(path.join(root, ".inspa"));
    writeFileSync(settingsPath(root), "{ nope");
    expect(readSettings(root)).toEqual({ schemaVersion: 1 });
  });

  it("lets the env override the file", async () => {
    await writeSettings(root, { provider: "fake", model: "opus", optionsModel: "sonnet" });
    expect(resolveAgentSettings(root, { INSPA_OPTIONS_MODEL: "haiku" })).toMatchObject({ provider: "fake", edit: "opus", options: "haiku", plan: "opus" });
    const r = resolveAgentSettings(root, { INSPA_AGENT: "claude", INSPA_MODEL: "sonnet" });
    expect(r).toMatchObject({ provider: "claude", edit: "sonnet", options: "sonnet", plan: "sonnet" });
    expect(r.env).toEqual({ provider: "claude", model: "sonnet" });
  });
});

describe("Live URL (DA-6)", () => {
  it("saves an http(s) address without its trailing slash, clears it with an empty string, refuses anything else", async () => {
    await writeSettings(root, { liveUrl: " https://api.example.com/ " });
    expect(readSettings(root).liveUrl).toBe("https://api.example.com");
    await writeSettings(root, { liveUrl: "http://localhost:4000/v1/" });
    expect(readSettings(root).liveUrl).toBe("http://localhost:4000/v1");
    for (const bad of ["ftp://x.test", "not a url", fakeCredentialUrl("https", "user", "pw", "x.test"), 5])
      await expect(writeSettings(root, { liveUrl: bad })).rejects.toThrow(/liveUrl/);
    await writeSettings(root, { liveUrl: "" });
    expect(readSettings(root).liveUrl).toBeUndefined();
  });
});

describe("lanes (#144)", () => {
  it("saves a lane count from 1 to 8, turns lanes off with null or an empty string, refuses anything else", async () => {
    expect(readSettings(root).lanes).toBeUndefined();
    await writeSettings(root, { lanes: 3 });
    expect(readSettings(root).lanes).toBe(3);
    for (const bad of [0, 9, 2.5, "3", true, -1]) await expect(writeSettings(root, { lanes: bad })).rejects.toThrow(/lanes/);
    expect(readSettings(root).lanes).toBe(3);
    await writeSettings(root, { lanes: null });
    expect(readSettings(root).lanes).toBeUndefined();
    await writeSettings(root, { lanes: 8 });
    await writeSettings(root, { lanes: "" });
    expect(readSettings(root).lanes).toBeUndefined();
  });
});

describe("session budget (#14)", () => {
  it("saves a ceiling in tokens and/or dollars as a whole, removes it with null or an empty string, refuses anything else", async () => {
    expect(readSettings(root).sessionBudget).toBeUndefined();
    await writeSettings(root, { sessionBudget: { tokens: 200_000, usd: 5 } });
    expect(readSettings(root).sessionBudget).toEqual({ tokens: 200_000, usd: 5 });
    // A patch replaces it as a whole.
    await writeSettings(root, { sessionBudget: { usd: 2.5 } });
    expect(readSettings(root).sessionBudget).toEqual({ usd: 2.5 });
    for (const bad of [{ tokens: 0 }, { tokens: 1.5 }, { usd: 0 }, { usd: 10_001 }, { usd: "1" }, { cents: 3 }, 5, [1], "lots"])
      await expect(writeSettings(root, { sessionBudget: bad })).rejects.toThrow(/sessionBudget/);
    expect(readSettings(root).sessionBudget).toEqual({ usd: 2.5 });
    // An empty ceiling is none.
    await writeSettings(root, { sessionBudget: {} });
    expect(readSettings(root).sessionBudget).toBeUndefined();
    await writeSettings(root, { sessionBudget: { tokens: 10 } });
    await writeSettings(root, { sessionBudget: null });
    expect(readSettings(root).sessionBudget).toBeUndefined();
    await writeSettings(root, { sessionBudget: { tokens: 10 } });
    await writeSettings(root, { sessionBudget: "" });
    expect(readSettings(root).sessionBudget).toBeUndefined();
  });
});

describe("daily cost caps per agent (#314, C10)", () => {
  it("saves a cap, merges per agent, removes one with null and all with costCaps: null", async () => {
    await writeSettings(root, { provider: "claude", costCaps: { claude: 5 } });
    expect(readSettings(root)).toEqual({ schemaVersion: 1, provider: "claude", costCaps: { claude: 5 } });
    expect(JSON.parse(readFileSync(settingsPath(root), "utf8")).costCaps).toEqual({ claude: 5 });

    // Another agent's cap merges in; the first stays.
    await writeSettings(root, { costCaps: { openai: 2.5 } });
    expect(readSettings(root).costCaps).toEqual({ claude: 5, openai: 2.5 });

    // A patch without costCaps keeps them.
    await writeSettings(root, { model: "opus" });
    expect(readSettings(root)).toMatchObject({ model: "opus", costCaps: { claude: 5, openai: 2.5 } });

    await writeSettings(root, { costCaps: { claude: null } });
    expect(readSettings(root).costCaps).toEqual({ openai: 2.5 });

    await writeSettings(root, { costCaps: { openai: null } });
    expect(readSettings(root)).toEqual({ schemaVersion: 1, provider: "claude", model: "opus" });

    await writeSettings(root, { costCaps: { claude: 1, openai: 3 } });
    await writeSettings(root, { costCaps: null });
    expect(readSettings(root).costCaps).toBeUndefined();
  });

  it("rounds to the cent and refuses a cap that is not a positive amount, or an unknown agent", async () => {
    expect(parseSettings({ costCaps: { claude: 4.999 } }).costCaps).toEqual({ claude: 5 });
    expect(() => parseSettings({ costCaps: { claude: 0 } })).toThrow(/more than \$0/);
    expect(() => parseSettings({ costCaps: { claude: -1 } })).toThrow(/more than \$0/);
    expect(() => parseSettings({ costCaps: { claude: "5" } })).toThrow(/more than \$0/);
    expect(() => parseSettings({ costCaps: { claude: 10_001 } })).toThrow(/at most/);
    expect(() => parseSettings({ costCaps: { gemini: 5 } })).toThrow(/agents must be one of/);
    expect(() => parseSettings({ costCaps: [5] })).toThrow(/costCaps/);

    // A refused patch leaves the file as it was.
    await writeSettings(root, { costCaps: { claude: 5 } });
    await expect(writeSettings(root, { costCaps: { claude: 0 } })).rejects.toThrow(/more than \$0/);
    expect(readSettings(root).costCaps).toEqual({ claude: 5 });
  });
});

describe("getAgent with a model (#524)", () => {
  it("passes the model to Claude and records it on the fake agent; default means none", () => {
    expect(getAgent("claude", { model: "sonnet" }).model).toBe("sonnet");
    expect(getAgent("claude", { model: "default" }).model).toBeUndefined();
    expect(getAgent("claude").model).toBeUndefined();
    const fake = getAgent("fake", { model: "haiku" });
    expect(fake).toBeInstanceOf(FakeAgent);
    expect(fake.model).toBe("haiku");
  });

  it("getAgentFor picks the provider and the role's model from the settings file", async () => {
    await writeSettings(root, { provider: "fake", model: "opus", optionsModel: "sonnet" });
    const options = getAgentFor(root, "options", {});
    expect(options).toBeInstanceOf(FakeAgent);
    expect(options.model).toBe("sonnet");
    expect(getAgentFor(root, "edit", {}).model).toBe("opus");
    // Read on every call: a change applies to the next run.
    await writeSettings(root, { provider: "claude", optionsModel: "haiku" });
    const next = getAgentFor(root, "options", {});
    expect(next).toBeInstanceOf(ClaudeAgent);
    expect(next.model).toBe("haiku");
  });

  it("the Claude adapter sends the model to the SDK; the fake agent reports it in a status event", async () => {
    let seen: Record<string, unknown> | undefined;
    const agent = new ClaudeAgent({
      model: "sonnet",
      query: (params) => {
        seen = params.options;
        return (async function* () {
          yield { type: "result", subtype: "success", result: "ok" };
        })();
      },
    });
    mkdirSync(path.join(root, "src"));
    writeFileSync(path.join(root, "src", "A.tsx"), "export const A = () => <div>hi</div>;\n");
    await agent.run({ prompt: "x", context: { target: { file: "src/A.tsx", line: 1, column: 23 } } }, { cwd: root });
    expect(seen?.model).toBe("sonnet");
    const events: string[] = [];
    await new FakeAgent({ model: "haiku" }).run(
      { prompt: "x", context: { target: { file: "src/A.tsx", line: 1, column: 23 } } },
      { cwd: root, onEvent: (e) => events.push(e.message) },
    );
    expect(events).toContain("FakeAgent: asked for model haiku (ignored)");
  });
});
